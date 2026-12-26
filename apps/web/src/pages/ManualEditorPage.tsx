import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {
  Box,
  Check,
  ChevronDown,
  ChevronsLeft,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  Film,
  Hand,
  Image as ImageIcon,
  Lock,
  Magnet,
  MapPin,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  MousePointer2,
  Music,
  Package,
  Palette,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Scissors,
  Search,
  SkipBack,
  SkipForward,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  UserCheck,
  Volume2,
  VolumeX,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { BrandMotionPanel } from '@/components/BrandMotionPanel';
import { ContextualActionBar } from '@/components/ContextualActionBar';
import { ExportModal, type ExportFormatId } from '@/components/ExportModal';
import { MediaPreview } from '@/components/MediaPreview';
import { ReinforceEditingPanels, type ReinforceSectionId } from '@/components/nle/ReinforceEditingPanels';
import {
  StudioDropdownMenu,
  StudioSelect,
  StudioSlider,
  StudioSwitch,
  type StudioDropdownMenuItem,
} from '@/components/StudioControls';
import { StudioPrevisTools } from '@/components/StudioPrevisTools';
import { formatFriendlyAssetName } from '@/components/VisualAssetPicker';
import { WaveformTrack } from '@/components/WaveformTrack';
import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';
import { formatApiError, narralumeApi } from '@/lib/api';
import {
  computeTimelineZoom,
  formatShortDuration,
  formatTimecode,
  probeMediaWithMediabunny,
  removeTrackGapsWithOpenReel,
} from '@/lib/nleCore';
import {
  isBackendProjectId,
  useStudioStore,
  type StudioObjectPackData,
  type StudioPackType,
} from '@/store/useStudioStore';
import type { ColorConfig, TimelineClip, TimelineState, TimelineTrack } from '@/lib/types';

const SyncedTimelineAudio: React.FC<{
  src: string;
  playing: boolean;
  muted: boolean;
  seekTimeSec: number;
  volume: number;
}> = ({ src, playing, muted, seekTimeSec, volume }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.muted = muted;
    el.volume = Math.max(0, Math.min(1, volume));
  }, [muted, volume]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (Number.isFinite(seekTimeSec) && Math.abs(el.currentTime - seekTimeSec) > 0.35) {
      try {
        el.currentTime = Math.max(0, seekTimeSec);
      } catch {
        // metadata not yet loaded
      }
    }
    if (playing) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [playing, seekTimeSec, src]);

  return <audio ref={audioRef} src={src} preload="auto" className="hidden" />;
};

const MANUAL_PACK_META: Record<
  StudioPackType,
  { label: string; icon: React.ComponentType<{ className?: string }> }
> = {
  character: { label: '角色', icon: UserCheck },
  product: { label: '道具', icon: Package },
  scene: { label: '场景', icon: MapPin },
  style: { label: '风格', icon: Palette },
};

interface BinItem {
  id: string;
  asset_id?: string | null;
  shot_id?: string;
  label: string;
  meta: string;
  tc: string;
  dur: string;
  frames: number;
  thumb?: string;
  kind: 'video' | 'image' | 'audio';
  mime?: string;
  targetTrack: 'V1' | 'A1' | 'A2';
}

const NON_MEDIA_EXT_RE = /\.(json|zip|otio|mlt|srt|vtt|txt|csv|md|xml|ya?ml|log|pdf|tar|gz|7z|rar|cube|bin|py|js|ts)(\?|#|$)/i;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi|m4v|ts|mpe?g)(\?|#|$)/i;
const AUDIO_EXT_RE = /\.(mp3|wav|m4a|aac|flac|ogg|opus|wma)(\?|#|$)/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|tiff?)(\?|#|$)/i;

function classifyEditableMediaAsset(mimeRaw: unknown, filenameRaw: unknown): 'video' | 'image' | 'audio' | null {
  const mime = String(mimeRaw || '').trim().toLowerCase();
  const name = String(filenameRaw || '').trim().toLowerCase();

  if (NON_MEDIA_EXT_RE.test(name)) return null;
  if (
    mime.includes('json') ||
    mime.includes('zip') ||
    mime.startsWith('text/') ||
    (mime.startsWith('application/') && !VIDEO_EXT_RE.test(name) && !AUDIO_EXT_RE.test(name) && !IMAGE_EXT_RE.test(name))
  ) {
    return null;
  }

  if (mime.startsWith('video/') || VIDEO_EXT_RE.test(name)) return 'video';
  if (mime.startsWith('audio/') || AUDIO_EXT_RE.test(name)) return 'audio';
  if (mime.startsWith('image/') || IMAGE_EXT_RE.test(name)) return 'image';
  return null;
}

function extractAssetIdFromPreviewUrl(url?: string | null): string | null {
  if (!url) return null;
  const m = url.match(/\/api\/v1\/assets\/([^/?#]+)\/content/i);
  return m ? m[1] : null;
}

const DraggableBinClip: React.FC<{
  clip: BinItem;
  onQuickAdd: () => void;
}> = ({ clip, onQuickAdd }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return draggable({
      element: el,
      getInitialData: () => ({
        kind: 'bin-clip',
        asset_id: clip.shot_id ? (clip.asset_id || '') : clip.id,
        shot_id: clip.shot_id,
        label: clip.label,
        duration_frames: clip.frames,
        preview_url: clip.thumb,
        targetTrack: clip.targetTrack,
      }),
    });
  }, [clip]);

  return (
    <div
      ref={ref}
      onDoubleClick={onQuickAdd}
      title="拖拽至下方轨道或点击右侧按钮插入时间线"
      className="group flex cursor-grab items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-2 transition-colors hover:border-[var(--accent)]/60"
    >
      <div className="relative flex h-12 w-18 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[#151515]">
        {clip.thumb ? (
          <MediaPreview compact src={clip.thumb} alt={clip.label} className="h-full w-full object-cover" />
        ) : clip.kind === 'video' ? (
          <Film className="h-4.5 w-4.5 text-[var(--accent)]" />
        ) : clip.kind === 'image' ? (
          <ImageIcon className="h-4.5 w-4.5 text-[var(--accent)]" />
        ) : (
          <Music className="h-4.5 w-4.5 text-[var(--accent)]" />
        )}
        <span className="timecode absolute bottom-0.5 right-1 rounded bg-black/70 px-1 text-[9px] text-white">
          {clip.dur}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium text-[var(--text)]" title={clip.label}>
          {formatFriendlyAssetName({ original_name: clip.label })}
        </div>
        <div className="mt-0.5 truncate text-[10.5px] text-[var(--muted-dim)]">{clip.meta}</div>
        <div className="timecode text-[10px] text-[var(--muted)]">{clip.tc}</div>
      </div>
      <button
        type="button"
        onClick={onQuickAdd}
        title={`一键插入 ${clip.targetTrack} 轨道`}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

type ClipMenuActionType = 'split' | 'duplicate' | 'reverse' | 'extract_frame' | 'ai_edit' | 'ripple_delete';

const DropTrackLane: React.FC<{
  track: TimelineTrack;
  selectedClipId: string;
  pxPerFrame: number;
  playheadLeftPx: number;
  tool: 'select' | 'hand' | 'trim';
  fpsInt: number;
  snapFrame: (rawFrame: number) => number;
  onSelectClip: (id: string, kind: TimelineTrack['kind']) => void;
  onMoveClip: (clipId: string, nextStartFrame: number) => void;
  onTrimClip: (clipId: string, nextDurationFrames: number) => void;
  onClipMenuAction: (action: ClipMenuActionType, clip: TimelineClip, track: TimelineTrack) => void;
  onDropBinClip: (trackId: string, data: Record<string, unknown>) => void;
}> = ({
  track,
  selectedClipId,
  pxPerFrame,
  playheadLeftPx,
  tool,
  fpsInt,
  snapFrame,
  onSelectClip,
  onMoveClip,
  onTrimClip,
  onClipMenuAction,
  onDropBinClip,
}) => {
  const laneRef = useRef<HTMLDivElement | null>(null);
  const [over, setOver] = useState(false);
  const [menuClipId, setMenuClipId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{
    clipId: string;
    mode: 'move' | 'trim';
    startFrame: number;
    durationFrames: number;
  } | null>(null);
  const justDraggedRef = useRef(false);

  useEffect(() => {
    const el = laneRef.current;
    if (!el) return;
    return dropTargetForElements({
      element: el,
      onDragEnter: () => setOver(true),
      onDragLeave: () => setOver(false),
      onDrop: ({ source }) => {
        setOver(false);
        if (source.data.kind === 'bin-clip') {
          onDropBinClip(track.id, source.data);
        }
      },
    });
  }, [track.id, onDropBinClip]);

  const startClipDrag = (
    e: React.MouseEvent,
    clip: TimelineClip,
    mode: 'move' | 'trim',
  ) => {
    if (e.button !== 0 || track.locked || tool === 'hand') return;
    const targetEl = e.target as HTMLElement | null;
    if (mode === 'move' && targetEl?.closest('button,[data-clip-menu-trigger="true"],[data-clip-trim-handle="true"]')) {
      return;
    }
    if (mode === 'trim') {
      e.preventDefault();
      e.stopPropagation();
    }
    const startX = e.clientX;
    const origStart = clip.timeline_start_frame;
    const origDur = clip.timeline_duration_frames;
    let moved = false;
    let latestStart = origStart;
    let latestDur = origDur;

    const onMove = (mv: MouseEvent) => {
      const dx = mv.clientX - startX;
      if (!moved && Math.abs(dx) < 4) return;
      moved = true;
      const deltaFrames = Math.round(dx / Math.max(0.1, pxPerFrame));
      if (mode === 'move') {
        const raw = Math.max(0, origStart + deltaFrames);
        latestStart = Math.max(0, snapFrame(raw));
        setDragState({ clipId: clip.id, mode, startFrame: latestStart, durationFrames: origDur });
      } else {
        latestDur = Math.max(12, origDur + deltaFrames);
        setDragState({ clipId: clip.id, mode, startFrame: origStart, durationFrames: latestDur });
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDragState(null);
      if (moved) {
        justDraggedRef.current = true;
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 120);
        if (mode === 'move' && latestStart !== origStart) {
          onMoveClip(clip.id, latestStart);
        } else if (mode === 'trim' && latestDur !== origDur) {
          onTrimClip(clip.id, latestDur);
        }
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const buildClipMenuItems = (clip: TimelineClip): StudioDropdownMenuItem[] => {
    const isVisual = track.kind === 'video' || track.kind === 'graphic';
    const isAudio = track.kind === 'audio';
    const items: StudioDropdownMenuItem[] = [
      {
        id: 'split',
        label: '在播放头分割',
        desc: '按播放头位置一分为二（否则从中点分割）',
        icon: <Scissors className="h-3.5 w-3.5" />,
        disabled: track.locked,
        onSelect: () => onClipMenuAction('split', clip, track),
      },
      {
        id: 'duplicate',
        label: '复制片段',
        desc: `复制当前片段追加至 ${track.id} 轨道`,
        icon: <Copy className="h-3.5 w-3.5" />,
        disabled: track.locked,
        onSelect: () => onClipMenuAction('duplicate', clip, track),
      },
    ];
    if (isVisual || isAudio) {
      items.push({
        id: 'reverse',
        label: clip.speed?.reverse ? '取消倒放' : '倒放切换',
        desc: clip.speed?.reverse ? '恢复正向时间流播放' : '启用片段倒放效果',
        icon: <RotateCcw className="h-3.5 w-3.5" />,
        disabled: track.locked,
        onSelect: () => onClipMenuAction('reverse', clip, track),
      });
    }
    if (track.kind === 'video') {
      items.push({
        id: 'extract_frame',
        label: '提取关键帧',
        desc: '截取高清静帧供分镜或改图复用',
        icon: <ImageIcon className="h-3.5 w-3.5" />,
        onSelect: () => onClipMenuAction('extract_frame', clip, track),
      });
    }
    if (isVisual || isAudio) {
      items.push({
        id: 'ai_edit',
        label: isAudio ? 'AI 降噪 / 口型同步' : 'AI 局部精修',
        desc: isAudio ? '原地唤起音频工坊降噪或口型同步' : '原地唤起工坊抽屉局部精修/去物/改图',
        icon: <Wand2 className="h-3.5 w-3.5" />,
        onSelect: () => onClipMenuAction('ai_edit', clip, track),
      });
    }
    items.push({
      id: 'ripple_delete',
      label: '波纹删除',
      desc: '删除该片段并自动收拢后续轨道空隙',
      icon: <Trash2 className="h-3.5 w-3.5" />,
      danger: true,
      disabled: track.locked,
      separatorBefore: true,
      onSelect: () => onClipMenuAction('ripple_delete', clip, track),
    });
    return items;
  };

  const renderClipMenuTrigger = (clip: TimelineClip, sel: boolean) => (
    <StudioDropdownMenu
      open={menuClipId === clip.id}
      onOpenChange={(open) => {
        if (open) onSelectClip(clip.id, track.kind);
        setMenuClipId(open ? clip.id : null);
      }}
      align="end"
      side="top"
      contentClassName="w-[228px]"
      testId={`timeline-clip-menu-${clip.id}`}
      items={buildClipMenuItems(clip)}
      trigger={
        <button
          type="button"
          data-clip-menu-trigger="true"
          aria-label={`片段「${clip.label}」快捷操作`}
          title="片段快捷操作（右键片段也可打开）"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className={`relative z-20 ml-1 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded bg-black/45 text-white/85 transition hover:bg-[var(--accent)] hover:text-[var(--on-accent)] ${
            sel || menuClipId === clip.id ? 'opacity-100' : 'opacity-0 group-hover/clip:opacity-100'
          }`}
        >
          <MoreHorizontal className="h-3 w-3" />
        </button>
      }
    />
  );

  return (
    <div
      ref={laneRef}
      className={`relative h-full flex-1 transition-colors ${over ? 'bg-[var(--accent-soft)]' : 'bg-[var(--bg)]/45'}`}
    >
      {track.kind === 'audio' ? (
        <div className="relative h-full w-full">
          {track.clips.length === 0 ? (
            <div className="flex h-full items-center px-1 opacity-75">
              <WaveformTrack
                color={track.id === 'A1' ? '#16805B' : '#0E746D'}
                progressColor={track.id === 'A1' ? '#34D399' : '#2CA69B'}
                audioUrl={undefined}
                seed={track.id === 'A1' ? 2 : 7}
                height={30}
                muted={track.muted}
              />
            </div>
          ) : (
            track.clips.map((clip) => {
              const isDraggingThis = dragState?.clipId === clip.id;
              const liveStart = isDraggingThis ? dragState.startFrame : clip.timeline_start_frame;
              const liveDur = isDraggingThis ? dragState.durationFrames : clip.timeline_duration_frames;
              const left = Math.round(liveStart * pxPerFrame);
              const width = Math.max(72, Math.round(liveDur * pxPerFrame));
              const sel = selectedClipId === clip.id;
              return (
                <div
                  key={clip.id}
                  role="button"
                  tabIndex={0}
                  onMouseDown={(e) => startClipDrag(e, clip, 'move')}
                  onClick={() => {
                    if (justDraggedRef.current) return;
                    onSelectClip(clip.id, track.kind);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectClip(clip.id, track.kind);
                    setMenuClipId(clip.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') onSelectClip(clip.id, track.kind);
                  }}
                  style={{ left: `${left}px`, width: `${width}px` }}
                  title={`${clip.label}（左右拖拽移动位置，拖动右边缘微调时长，右键打开快捷菜单）`}
                  className={`group/clip absolute top-1 bottom-1 flex select-none items-center gap-1 overflow-hidden rounded-lg border px-2 pr-2.5 text-left text-[11px] transition-colors ${
                    track.locked ? 'cursor-default' : isDraggingThis ? 'z-20 cursor-grabbing shadow-lg' : 'cursor-grab'
                  } ${
                    track.id === 'A1' ? 'bg-[#163326]/90 text-[#BBF7D0]' : 'bg-[#1B2A32]/90 text-[#BAE6FD]'
                  } ${sel ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)]'}`}
                >
                  {clip.preview_url && (
                    <div className="pointer-events-none absolute inset-0 opacity-45">
                      <WaveformTrack
                        color={track.id === 'A1' ? '#34D399' : '#38BDF8'}
                        progressColor="#FFFFFF"
                        audioUrl={clip.preview_url}
                        height={28}
                        muted={track.muted}
                      />
                    </div>
                  )}
                  <Music className="relative z-10 h-3 w-3 shrink-0 opacity-90" />
                  <span className="relative z-10 truncate font-medium">
                    {isDraggingThis
                      ? dragState.mode === 'move'
                        ? `起始 ${formatTimecode(liveStart, fpsInt)}`
                        : `时长 ${formatShortDuration(liveDur, fpsInt)}`
                      : clip.label}
                  </span>
                  <span className="timecode relative z-10 ml-auto shrink-0 text-[9.5px] opacity-80">
                    {Math.round((clip.gain ?? 1) * 100)}%
                  </span>
                  {renderClipMenuTrigger(clip, sel)}
                  {!track.locked && (
                    <span
                      data-clip-trim-handle="true"
                      title="拖动右边缘调整片段时长"
                      onMouseDown={(e) => startClipDrag(e, clip, 'trim')}
                      onClick={(e) => e.stopPropagation()}
                      className={`absolute right-0 top-0 bottom-0 z-20 w-2 cursor-ew-resize transition-colors ${
                        sel ? 'bg-[var(--accent)]/45 hover:bg-[var(--accent)]' : 'bg-transparent hover:bg-[var(--accent)]/70'
                      }`}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        track.clips.map((clip) => {
          const isDraggingThis = dragState?.clipId === clip.id;
          const liveStart = isDraggingThis ? dragState.startFrame : clip.timeline_start_frame;
          const liveDur = isDraggingThis ? dragState.durationFrames : clip.timeline_duration_frames;
          const left = Math.round(liveStart * pxPerFrame);
          const width = Math.max(56, Math.round(liveDur * pxPerFrame));
          const sel = selectedClipId === clip.id;
          return (
            <div
              key={clip.id}
              role="button"
              tabIndex={0}
              onMouseDown={(e) => startClipDrag(e, clip, 'move')}
              onClick={() => {
                if (justDraggedRef.current) return;
                onSelectClip(clip.id, track.kind);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onSelectClip(clip.id, track.kind);
                setMenuClipId(clip.id);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onSelectClip(clip.id, track.kind);
              }}
              style={{ left: `${left}px`, width: `${width}px` }}
              title={`${clip.text || clip.label}（左右拖拽移动位置，拖动右边缘微调时长，右键打开快捷菜单）`}
              className={`group/clip absolute top-1.5 bottom-1.5 flex select-none items-center overflow-hidden rounded-lg border px-2 pr-2.5 text-left text-[11px] transition-colors ${
                track.locked ? 'cursor-default' : isDraggingThis ? 'z-20 cursor-grabbing shadow-lg' : 'cursor-grab'
              } ${
                track.kind === 'video'
                  ? 'bg-[#1E2422] text-[#F1F4F2]'
                  : track.kind === 'graphic'
                    ? 'bg-[#1F2430] text-[#E2E8F0]'
                    : 'bg-[#15302D] text-[#CCFBF1]'
              } ${sel ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)]'}`}
            >
              {track.kind === 'video' && clip.preview_url && (
                <MediaPreview src={clip.preview_url} alt="" className="pointer-events-none mr-1.5 h-6 w-10 shrink-0 rounded object-cover" />
              )}
              <span className="min-w-0 flex-1 truncate font-medium">
                {isDraggingThis
                  ? dragState.mode === 'move'
                    ? `起始 ${formatTimecode(liveStart, fpsInt)}`
                    : `时长 ${formatShortDuration(liveDur, fpsInt)}`
                  : clip.text || clip.label}
              </span>
              {renderClipMenuTrigger(clip, sel)}
              {!track.locked && (
                <span
                  data-clip-trim-handle="true"
                  title="拖动右边缘调整片段时长"
                  onMouseDown={(e) => startClipDrag(e, clip, 'trim')}
                  onClick={(e) => e.stopPropagation()}
                  className={`absolute right-0 top-0 bottom-0 z-20 w-2 cursor-ew-resize transition-colors ${
                    sel ? 'bg-[var(--accent)]/45 hover:bg-[var(--accent)]' : 'bg-transparent hover:bg-[var(--accent)]/70'
                  }`}
                />
              )}
            </div>
          );
        })
      )}

      <div
        style={{ left: `${playheadLeftPx}px` }}
        className="pointer-events-none absolute top-0 bottom-0 z-10 w-[1.5px] bg-[var(--cinema-mark)] shadow-[0_0_8px_rgba(200,75,49,0.55)]"
      />
    </div>
  );
};

export const ManualEditorPage: React.FC = () => {
  const { projectId } = useParams<{ projectId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    projects,
    activeProjectId,
    selectProject,
    updateShot,
    splitClip,
    deleteClip,
    updateClip,
    updateColorConfig,
    updateAudioConfig,
    toggleTrackFlag,
    appendClipToTrack,
    updateSubtitleClip,
    undoTimeline,
    redoTimeline,
    addTimelineMarker,
    openStudioDrawer,
    inspectStudioObject,
    selectedStudioObject,
    studioObjectsVersion,
    backendOnline,
    sharedPlayheadFrame,
    setSharedPlayheadFrame,
    liveAvailability,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];

  const [binTab, setBinTab] = useState<'media' | 'shots' | 'music' | 'packs'>('media');
  const [binSearch, setBinSearch] = useState('');
  const [uploadedAssets, setUploadedAssets] = useState<BinItem[]>([]);
  const [studioPacks, setStudioPacks] = useState<StudioObjectPackData[]>([]);
  const [packsLoading, setPacksLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const otioInputRef = useRef<HTMLInputElement | null>(null);

  const [inspectorTab, setInspectorTab] = useState<'video' | 'audio' | 'subtitle' | 'brand'>('video');
  const [useProxyMode, setUseProxyMode] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(`narralume_nle_proxy_${pid}`);
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [nativeOpenReelMode, setNativeOpenReelMode] = useState(false);
  const [openReelAvailable, setOpenReelAvailable] = useState(false);
  const [tool, setTool] = useState<'select' | 'hand' | 'trim'>('select');
  const [snapOn, setSnapOn] = useState(true);
  const [playheadFrame, setPlayheadFrame] = useState<number>(() => Math.max(0, sharedPlayheadFrame || 0));
  const [selectedClipId, setSelectedClipId] = useState<string>('');
  const [zoomPps, setZoomPps] = useState(32);
  const [playing, setPlaying] = useState(false);
  const [previewMuted, setPreviewMuted] = useState(false);
  const [previsOpen, setPrevisOpen] = useState<'none' | '2d' | '3d' | 'map'>('none');
  const [activeLut, setActiveLut] = useState<'none' | 'cinema_teal_orange' | 'cold_noir' | 'warm_film'>('none');
  const [projectLuts, setProjectLuts] = useState<Array<Record<string, unknown>>>([]);
  const [draftColorPatch, setDraftColorPatch] = useState<Partial<ColorConfig>>({});
  const colorDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingColorPatchRef = useRef<Partial<ColorConfig>>({});
  const [activeColorSpace, setActiveColorSpace] = useState<'Rec.709' | 'Rec.2020' | 'Display-P3'>('Rec.709');
  const [audioLang, setAudioLang] = useState('zh-CN');
  const [audioEmotion, setAudioEmotion] = useState('warm');
  const previewMonitorRef = useRef<HTMLDivElement | null>(null);
  const monitorViewportRef = useRef<HTMLDivElement | null>(null);
  const [monitorViewportSize, setMonitorViewportSize] = useState<{ w: number; h: number }>({ w: 640, h: 360 });
  const [monitorZoom, setMonitorZoom] = useState<number>(1);
  const [monitorPan, setMonitorPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const monitorPanDragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });
  const [showSubtitleOverlay, setShowSubtitleOverlay] = useState<boolean>(true);
  const [isMonitorFullscreen, setIsMonitorFullscreen] = useState<boolean>(false);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const handPanRef = useRef<{ active: boolean; startX: number; scrollLeft: number }>({ active: false, startX: 0, scrollLeft: 0 });

  // Real Audio / Subtitle UI state (clip & timeline params read/write directly to project.timeline_data!)
  const [denoiseEnabled, setDenoiseEnabled] = useState(true);
  const [stemSplitEnabled, setStemSplitEnabled] = useState(false);
  const [audioDialogueText, setAudioDialogueText] = useState('');
  const [audioMusicPrompt, setAudioMusicPrompt] = useState('电影感暖色调弦乐与钢琴氛围配乐');
  const [audioSfxPrompt, setAudioSfxPrompt] = useState('自然环境风声与轻缓脚步同步音效');

  // Shooting StyleBible state wired to GET/PATCH /api/v1/projects/{id}/style-bible (UX-P1-1)
  const [styleVisualTone, setStyleVisualTone] = useState('');
  const [styleLightingRules, setStyleLightingRules] = useState('');
  const [styleLensLanguage, setStyleLensLanguage] = useState('');
  const [styleColorPalette, setStyleColorPalette] = useState('');
  const [styleForbiddenElements, setStyleForbiddenElements] = useState('');
  const [styleBibleSaving, setStyleBibleSaving] = useState(false);

  // Real Subtitle Inspector controls (persisted in timeline_data + localStorage per project!)
  const [subtitleFontSize, setSubtitleFontSize] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem(`narralume_sub_size_${pid}`));
      return saved >= 12 && saved <= 28 ? saved : 15;
    } catch {
      return 15;
    }
  });
  const subtitleSizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showSafeArea, setShowSafeArea] = useState(false);

  useEffect(() => {
    return () => {
      if (subtitleSizeTimerRef.current) clearTimeout(subtitleSizeTimerRef.current);
      if (colorDebounceTimerRef.current) clearTimeout(colorDebounceTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!backendOnline || !project?.id || !isBackendProjectId(project.id)) {
      setProjectLuts([]);
      return;
    }
    let alive = true;
    narralumeApi
      .listProjectLuts(project.id)
      .then((res) => {
        if (!alive) return;
        const items = Array.isArray(res.items) ? res.items : [];
        const deduped: Array<Record<string, unknown>> = [];
        const seen = new Set<string>();
        for (const item of items) {
          const key = String(item.preset || item.id || item.name || '').toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          deduped.push(item);
        }
        setProjectLuts(deduped);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [backendOnline, project?.id]);

  useEffect(() => {
    if (!colorDebounceTimerRef.current) {
      setDraftColorPatch({});
    }
  }, [project?.id, project?.timeline_data?.revision_id]);

  useEffect(() => {
    const tracks = project?.timeline_data?.tracks;
    const subTrk = Array.isArray(tracks) ? tracks.find((t) => t.kind === 'subtitle' || t.id === 'T1') : undefined;
    const trkRaw = subTrk as (TimelineTrack & { ui_font_size?: number; font_size?: number }) | undefined;
    const firstSub = subTrk?.clips?.[0] as (Record<string, unknown> | undefined);
    const persistedUi =
      Number(firstSub?.ui_font_size || trkRaw?.ui_font_size || 0) ||
      (Number(firstSub?.font_size || trkRaw?.font_size || 0) >= 29
        ? Math.round(Number(firstSub?.font_size || trkRaw?.font_size) / 2.8)
        : Number(firstSub?.font_size || trkRaw?.font_size || 0));
    if (persistedUi >= 12 && persistedUi <= 28) {
      setSubtitleFontSize(persistedUi);
      return;
    }
    try {
      const saved = Number(window.localStorage.getItem(`narralume_sub_size_${pid}`));
      if (saved >= 12 && saved <= 28) {
        setSubtitleFontSize(saved);
        return;
      }
    } catch {
      // ignore storage errors
    }
    setSubtitleFontSize(15);
  }, [pid, project?.timeline_data?.revision_id]);

  // Shared Commercial ExportModal
  const [exportOpen, setExportOpen] = useState(false);
  const [exportDefaultFormat, setExportDefaultFormat] = useState<ExportFormatId>('mp4_1080p');

  // Wave 4 Reinforce Editing & Previs Drawer (?tool=transcript|rough_cut|previs)
  const [reinforceTool, setReinforceTool] = useState<ReinforceSectionId | null>(() => {
    const raw = searchParams.get('tool');
    return raw === 'transcript' || raw === 'rough_cut' || raw === 'previs' ? raw : null;
  });

  useEffect(() => {
    const raw = searchParams.get('tool');
    if (raw === 'transcript' || raw === 'rough_cut' || raw === 'previs') {
      setReinforceTool(raw);
      setNativeOpenReelMode(false);
    }
  }, [searchParams]);

  const openReinforceTool = (next: ReinforceSectionId) => {
    setReinforceTool(next);
    setNativeOpenReelMode(false);
    if (searchParams.get('tool') !== next) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set('tool', next);
      setSearchParams(nextParams, { replace: true });
    }
  };

  const closeReinforceTool = () => {
    setReinforceTool(null);
    if (searchParams.get('tool')) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('tool');
      setSearchParams(nextParams, { replace: true });
    }
  };

  const toggleReinforceTool = (next: ReinforceSectionId) => {
    if (reinforceTool === next) {
      closeReinforceTool();
    } else {
      openReinforceTool(next);
    }
  };

  useEffect(() => {
    const el = monitorViewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (previsOpen !== 'none') return;
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.15 : 0.15;
      setMonitorZoom((z) => {
        const next = Math.max(0.5, Math.min(3, Number((z + delta).toFixed(2))));
        if (next <= 1) setMonitorPan({ x: 0, y: 0 });
        return next;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [previsOpen]);

  // Direct wheel & Ctrl+wheel zoom on Timeline viewport (non-passive listener, zero warnings, real-time slider sync)
  useEffect(() => {
    const el = timelineScrollRef.current;
    if (!el || nativeOpenReelMode) return;
    const onTimelineWheel = (e: WheelEvent) => {
      if (e.shiftKey) {
        if (Math.abs(e.deltaY) > 0) {
          e.preventDefault();
          el.scrollLeft += e.deltaY;
        }
        return;
      }
      const zoomIntent = e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX);
      if (!zoomIntent || e.deltaY === 0) return;
      e.preventDefault();
      const zoomIn = e.deltaY < 0;
      const factor = zoomIn ? 1.14 : 0.88;
      setZoomPps((z) => {
        const computed = computeTimelineZoom(z, factor);
        const nudged = computed === z ? (zoomIn ? z + 2 : z - 2) : computed;
        return Math.max(14, Math.min(120, Math.round(nudged)));
      });
    };
    el.addEventListener('wheel', onTimelineWheel, { passive: false });
    return () => el.removeEventListener('wheel', onTimelineWheel);
  }, [nativeOpenReelMode]);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, backendOnline, selectProject]);

  // Hydrate Shooting StyleBible from backend GET /api/v1/projects/{id}/style-bible
  useEffect(() => {
    const localSb = (project?.settings?.shooting_style_bible as Record<string, unknown> | undefined) || {};
    const applySb = (sb: Record<string, unknown>) => {
      setStyleVisualTone(String(sb.visual_tone || ''));
      setStyleLightingRules(String(sb.lighting_rules || ''));
      setStyleLensLanguage(String(sb.lens_language || ''));
      setStyleColorPalette(
        Array.isArray(sb.color_palette)
          ? (sb.color_palette as unknown[]).map((x) => String(x || '').trim()).filter(Boolean).join(', ')
          : String(sb.color_palette || ''),
      );
      setStyleForbiddenElements(
        Array.isArray(sb.forbidden_elements)
          ? (sb.forbidden_elements as unknown[]).map((x) => String(x || '').trim()).filter(Boolean).join(', ')
          : String(sb.forbidden_elements || ''),
      );
    };
    applySb(localSb);
    if (!backendOnline || !project?.id || !isBackendProjectId(project.id)) return;
    let alive = true;
    narralumeApi
      .getStyleBible(project.id)
      .then((res) => {
        if (alive && res?.style_bible && typeof res.style_bible === 'object') {
          applySb(res.style_bible);
        }
      })
      .catch((err) => {
        if (alive) setToast(`读取项目风格圣经失败：${formatApiError(err)}`, 'warning');
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, project?.id]);

  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi
      .getSystemDiagnostics()
      .then((diag) => setOpenReelAvailable(Boolean((diag as Record<string, unknown>).openreel_studio_available)))
      .catch(() => {});
  }, [backendOnline]);

  const refreshLibraryAssets = async (targetProjectId: string) => {
    if (!backendOnline || !targetProjectId) return;
    try {
      const res = await narralumeApi.listAssets(targetProjectId);
      const mapped: BinItem[] = [];
      for (const a of res.items || []) {
        const mime = String(a.mime || a.media_type || '').trim();
        const id = String(a.id || '');
        const rawName = String(a.original_name || a.filename || id);
        const kind = classifyEditableMediaAsset(mime, rawName);
        if (!id || !kind) continue;

        const metaObj = (a.meta && typeof a.meta === 'object' ? (a.meta as Record<string, unknown>) : undefined);
        const durSec = Number(a.duration_s ?? metaObj?.duration_s ?? 0);
        const frames = Number.isFinite(durSec) && durSec > 0 ? Math.max(24, Math.round(durSec * 24)) : kind === 'image' ? 120 : 144;
        const kindLabel = kind === 'video' ? '视频素材' : kind === 'audio' ? '音频素材' : '图片素材';

        mapped.push({
          id,
          label: rawName,
          meta: `${kindLabel} · 已入库`,
          tc: formatTimecode(frames),
          dur: formatShortDuration(frames),
          frames,
          thumb: `/api/v1/assets/${id}/content`,
          kind,
          mime: mime || undefined,
          targetTrack: kind === 'audio' ? 'A2' : 'V1',
        });
      }
      setUploadedAssets(mapped);
    } catch {
      // keep existing assets list
    }
  };

  useEffect(() => {
    if (!backendOnline || !project?.id) return;
    void refreshLibraryAssets(project.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, project?.id]);

  useEffect(() => {
    if (!backendOnline) {
      setStudioPacks([]);
      return;
    }
    let alive = true;
    setPacksLoading(true);
    narralumeApi
      .listReferencePacks()
      .then((res) => {
        if (!alive) return;
        const parsed: StudioObjectPackData[] = (res.items || [])
          .map((raw) => {
            const pt = String(raw.pack_type || 'character');
            const packType: StudioPackType =
              pt === 'character' || pt === 'product' || pt === 'scene' || pt === 'style' ? pt : 'character';
            return {
              id: String(raw.id || ''),
              project_id: raw.project_id ? String(raw.project_id) : null,
              pack_type: packType,
              name: String(raw.name || '未命名对象包'),
              description: raw.description ? String(raw.description) : '',
              ref_asset_ids: Array.isArray(raw.ref_asset_ids)
                ? (raw.ref_asset_ids as unknown[]).map((x) => String(x || '')).filter(Boolean)
                : [],
              ref_weights:
                raw.ref_weights && typeof raw.ref_weights === 'object'
                  ? (raw.ref_weights as Record<string, number>)
                  : {},
              attributes:
                raw.attributes && typeof raw.attributes === 'object'
                  ? (raw.attributes as Record<string, unknown>)
                  : {},
              shot_states: Array.isArray(raw.shot_states)
                ? (raw.shot_states as Array<{ shot_label: string; wardrobe: string; expression: string; note: string }>)
                : [],
            };
          })
          .filter((p) => Boolean(p.id));
        setStudioPacks(parsed);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setPacksLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [backendOnline, studioObjectsVersion]);

  useEffect(() => {
    const cc = project?.timeline_data?.color_config;
    if (!cc) {
      setActiveLut('none');
      setActiveColorSpace('Rec.709');
      return;
    }
    if (!cc.lut_id && !cc.lut_path && !cc.lut_name) {
      setActiveLut('none');
    } else {
      const savedLuts = Array.isArray(project?.settings?.luts)
        ? (project.settings.luts as Array<Record<string, unknown>>)
        : [];
      const matched = cc.lut_id ? savedLuts.find((l) => String(l.id) === String(cc.lut_id)) : undefined;
      const rawKey = String(matched?.preset || cc.lut_preset || cc.lut_name || '');
      if (rawKey === 'cinema_teal_orange' || rawKey.includes('青橙')) {
        setActiveLut('cinema_teal_orange');
      } else if (rawKey === 'cold_noir' || rawKey.includes('冷调') || rawKey.includes('悬疑')) {
        setActiveLut('cold_noir');
      } else if (rawKey === 'warm_film' || rawKey.includes('暖调') || rawKey.includes('胶片')) {
        setActiveLut('warm_film');
      } else {
        setActiveLut('none');
      }
    }
    const rawCs = String(cc.output_space || cc.ocio_profile || '');
    if (rawCs.includes('Rec.2020')) {
      setActiveColorSpace('Rec.2020');
    } else if (rawCs.includes('Display-P3')) {
      setActiveColorSpace('Display-P3');
    } else {
      setActiveColorSpace('Rec.709');
    }
  }, [
    project?.id,
    project?.settings?.luts,
    project?.timeline_data?.color_config?.lut_id,
    project?.timeline_data?.color_config?.lut_name,
    project?.timeline_data?.color_config?.lut_path,
    project?.timeline_data?.color_config?.lut_preset,
    project?.timeline_data?.color_config?.output_space,
    project?.timeline_data?.color_config?.ocio_profile,
  ]);

  const tl = project?.timeline_data;
  const safeTracks: TimelineTrack[] = Array.isArray(tl?.tracks) ? tl.tracks : [];
  const tlFps = tl?.fps && tl.fps.num > 0 ? tl.fps.num / Math.max(1, tl.fps.den || 1) : 24;
  const tlFpsInt = Math.max(1, Math.round(tlFps));
  const contentEndFrames = Math.max(
    0,
    ...safeTracks.flatMap((t) =>
      (t.clips ?? []).map((c) => Math.max(0, Number(c.timeline_start_frame || 0) + Number(c.timeline_duration_frames || 0))),
    ),
    ...(tl?.markers ?? []).map((m) => Math.max(0, Number(m.frame || 0))),
  );
  const plannedShotsFrames = (project?.shots ?? []).reduce(
    (sum, s) => sum + Math.max(0, Number(s.duration_frames || 0)),
    0,
  );
  const fallbackEmptyFrames =
    plannedShotsFrames > 0
      ? plannedShotsFrames
      : Math.max(tlFpsInt * 5, Math.round(Number(project?.settings?.duration_seconds || 10) * tlFpsInt));
  const totalFrames = contentEndFrames > 0 ? contentEndFrames : fallbackEmptyFrames;

  useEffect(() => {
    setPlayheadFrame((f) => (f > totalFrames ? totalFrames : f));
  }, [totalFrames]);

  useEffect(() => {
    setSharedPlayheadFrame(playheadFrame);
  }, [playheadFrame, setSharedPlayheadFrame]);

  useEffect(() => {
    const firstClip = safeTracks.find((t) => t.id === 'V1')?.clips?.[0] || safeTracks.flatMap((t) => t.clips ?? [])[0];
    if (firstClip && !safeTracks.some((t) => (t.clips ?? []).some((c) => c.id === selectedClipId))) {
      setSelectedClipId(firstClip.id);
    }
  }, [project?.id, safeTracks, selectedClipId]);

  // Real timeline playback stepping via requestAnimationFrame
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const frameIntervalMs = 1000 / tlFps;
    const tick = (now: number) => {
      if (now - last >= frameIntervalMs) {
        last = now;
        setPlayheadFrame((f) => (f + 1 >= totalFrames ? 0 : f + 1));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, totalFrames, tlFps]);

  // Professional NLE keyboard shortcuts (Space, Ctrl/Cmd+Z/Y, C/S split, J/K/L shuttle, Left/Right frame step)
  useEffect(() => {
    if (!project) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || targetEl?.isContentEditable) return;
      if (e.key === 'Escape' && reinforceTool) {
        e.preventDefault();
        closeReinforceTool();
        return;
      }
      const lower = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if ((e.metaKey || e.ctrlKey) && lower === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoTimeline(project.id);
        else undoTimeline(project.id);
      } else if ((e.metaKey || e.ctrlKey) && lower === 'y') {
        e.preventDefault();
        redoTimeline(project.id);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (lower === 'c' || lower === 's')) {
        e.preventDefault();
        const clipsOnTracks = safeTracks.flatMap((t) => (t.locked ? [] : t.clips ?? []));
        if (clipsOnTracks.length === 0) {
          setToast('当前时间线暂无可分割的片段，请先从左侧导入或载入分镜', 'warning');
          return;
        }
        const selObj = clipsOnTracks.find((c) => c.id === selectedClipId);
        const target =
          selObj && playheadFrame > selObj.timeline_start_frame && playheadFrame < selObj.timeline_start_frame + selObj.timeline_duration_frames
            ? selObj
            : clipsOnTracks.find(
                (c) => playheadFrame > c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
              );
        if (!target) {
          setToast('请先将时间线播放头拖到片段中间，再点击分割', 'warning');
          return;
        }
        setSelectedClipId(target.id);
        splitClip(project.id, target.id, playheadFrame);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && lower === 'j') {
        e.preventDefault();
        setPlaying(false);
        setPlayheadFrame((f) => Math.max(0, f - 12));
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && lower === 'k') {
        e.preventDefault();
        setPlaying(false);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && lower === 'l') {
        e.preventDefault();
        setPlaying(true);
      } else if (e.key === 'ArrowLeft') {
        setPlayheadFrame((f) => Math.max(0, f - 1));
      } else if (e.key === 'ArrowRight') {
        setPlayheadFrame((f) => Math.min(totalFrames, f + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [project, selectedClipId, playheadFrame, totalFrames, splitClip, undoTimeline, redoTimeline, reinforceTool]);

  const [layoutPreset, setLayoutPreset] = useState<'standard' | 'review' | 'timeline' | 'color'>(() => {
    try {
      const saved = localStorage.getItem('narralume_nle_layout_v1');
      if (saved === 'review' || saved === 'timeline' || saved === 'color') return saved;
    } catch {
      // ignore storage errors
    }
    return 'standard';
  });
  const [timelineHeightPx, setTimelineHeightPx] = useState<number>(() => {
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const cap = Math.max(180, Math.min(260, Math.round(vh * 0.27)));
    try {
      const n = Number(localStorage.getItem('narralume_nle_tl_h_v1'));
      if (n >= 168 && n <= 460) return Math.min(n, Math.max(200, Math.round(vh * 0.32)));
    } catch {
      // ignore
    }
    return cap;
  });

  // Sync preview monitor frame to V1 clip, V2 overlay & T1 subtitle track under playheadFrame
  const v1Track = safeTracks.find((t) => t.id === 'V1');
  const v2Track = safeTracks.find((t) => t.id === 'V2');
  const activeVideoClip =
    v1Track?.clips.find(
      (c) => playheadFrame >= c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
    ) || v1Track?.clips[0];
  const allClips = safeTracks.flatMap((t) => (t.clips ?? []).map((c) => ({ track: t, clip: c })));

  // Keep V1 inspector selection synced to the active V1 clip under playhead when scrubbing/playing
  useEffect(() => {
    if (!activeVideoClip) return;
    const selTrack = allClips.find((e) => e.clip.id === selectedClipId)?.track;
    if (!selectedClipId || !selTrack || selTrack.id === 'V1') {
      if (selectedClipId !== activeVideoClip.id) {
        setSelectedClipId(activeVideoClip.id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVideoClip?.id]);

  useEffect(() => {
    const onFsChange = () => {
      setIsMonitorFullscreen(Boolean(previewMonitorRef.current && document.fullscreenElement === previewMonitorRef.current));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const el = monitorViewportRef.current;
    if (!el) return;
    const syncSize = () => {
      const w = Math.max(160, Math.floor(el.clientWidth));
      const h = Math.max(100, Math.floor(el.clientHeight));
      setMonitorViewportSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    const rafSync = () => requestAnimationFrame(syncSize);
    syncSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(rafSync) : null;
    if (ro) ro.observe(el);
    window.addEventListener('resize', rafSync);
    document.addEventListener('fullscreenchange', rafSync);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', rafSync);
      document.removeEventListener('fullscreenchange', rafSync);
    };
  }, [previsOpen, nativeOpenReelMode, isMonitorFullscreen, project?.id]);

  if (!project) return null;

  const STANDARD_LANES: TimelineTrack[] = [
    { id: 'V2', name: '叠加轨', kind: 'graphic', order: 0, locked: false, muted: false, clips: [] },
    { id: 'V1', name: '视频轨', kind: 'video', order: 1, locked: false, muted: false, clips: [] },
    { id: 'T1', name: '字幕轨', kind: 'subtitle', order: 2, locked: false, muted: false, clips: [] },
    { id: 'A1', name: '对话轨', kind: 'audio', order: 3, locked: false, muted: false, clips: [] },
    { id: 'A2', name: '音乐轨', kind: 'audio', order: 4, locked: false, muted: false, clips: [] },
  ];
  const existingById = new Map(safeTracks.map((trk) => [trk.id, trk]));
  const displayTracks: TimelineTrack[] = [
    ...STANDARD_LANES.map((std) => existingById.get(std.id) || std),
    ...safeTracks.filter((trk) => !STANDARD_LANES.some((s) => s.id === trk.id)),
  ];

  const color = {
    ocio_profile: 'ACEScg -> Rec.709',
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    saturation: 0,
    ...(tl?.color_config ?? {}),
    ...draftColorPatch,
  };

  const scheduleColorConfigUpdate = (patch: Partial<ColorConfig>, immediate = false) => {
    if (!project) return;
    setDraftColorPatch((prev) => ({ ...prev, ...patch }));
    pendingColorPatchRef.current = { ...pendingColorPatchRef.current, ...patch };
    if (colorDebounceTimerRef.current) {
      clearTimeout(colorDebounceTimerRef.current);
      colorDebounceTimerRef.current = null;
    }
    const flush = () => {
      const toSend = { ...pendingColorPatchRef.current };
      pendingColorPatchRef.current = {};
      colorDebounceTimerRef.current = null;
      if (Object.keys(toSend).length > 0) {
        updateColorConfig(project.id, toSend);
      }
    };
    if (immediate) {
      flush();
    } else {
      colorDebounceTimerRef.current = setTimeout(flush, 200);
    }
  };
  const pxPerFrame = zoomPps / tlFps;
  const playheadLeftPx = Math.round(playheadFrame * pxPerFrame);

  const activeOverlayClip = !v2Track?.muted
    ? v2Track?.clips.find(
        (c) => playheadFrame >= c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
      )
    : undefined;
  const selectedEntry = allClips.find((e) => e.clip.id === selectedClipId) || (activeVideoClip && v1Track ? { track: v1Track, clip: activeVideoClip } : allClips[0]);
  const selectedClip = selectedEntry?.clip;
  const selectedTrackKind: TimelineTrack['kind'] = selectedEntry?.track.kind ?? 'video';
  const activeAudioClip =
    selectedEntry?.track.kind === 'audio'
      ? selectedEntry.clip
      : safeTracks.find((t) => t.kind === 'audio' && t.clips.length > 0)?.clips[0];
  const resolveRealClipAssetId = (clip?: TimelineClip): string | undefined => {
    if (!clip) return undefined;
    const raw = clip.asset_id?.trim();
    if (
      raw &&
      !raw.startsWith('pending-') &&
      !raw.startsWith('sub-') &&
      !raw.startsWith('local-') &&
      !raw.startsWith('placeholder') &&
      !raw.startsWith('clip-') &&
      !raw.startsWith('shot-asset-') &&
      !raw.startsWith('shot-') &&
      !raw.startsWith('demo-') &&
      raw !== 'clip'
    ) {
      return raw;
    }
    return extractAssetIdFromPreviewUrl(clip.preview_url) || undefined;
  };
  const resolveClipPreviewUrl = (clip?: TimelineClip): string | undefined => {
    if (!clip) return undefined;
    if (clip.preview_url && clip.preview_url.trim()) return clip.preview_url;
    const aid = resolveRealClipAssetId(clip);
    if (!aid) return undefined;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(aid);
    const knownInAssets = uploadedAssets.some((a) => a.id === aid);
    return isUuid || knownInAssets ? `/api/v1/assets/${encodeURIComponent(aid)}/content` : undefined;
  };
  const activeAudioPlaybackClips = safeTracks
    .filter((t) => t.kind === 'audio' && !t.muted)
    .map((t) => {
      const clip = (t.clips ?? []).find(
        (c) => playheadFrame >= c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
      );
      if (!clip) return null;
      const src = resolveClipPreviewUrl(clip);
      if (!src) return null;
      const offsetSec = Math.max(0, (playheadFrame - clip.timeline_start_frame) / tlFps + (clip.source_pts || 0) / tlFps);
      const gain = Math.max(0, Math.min(1, Number(clip.gain ?? 1)));
      return { trackId: t.id, clipId: clip.id, src, offsetSec, gain };
    })
    .filter((x): x is { trackId: string; clipId: string; src: string; offsetSec: number; gain: number } => Boolean(x));
  const isClipImage = (clip?: TimelineClip): boolean => {
    if (!clip) return false;
    const aid = resolveRealClipAssetId(clip);
    const matchedAsset = aid ? uploadedAssets.find((a) => a.id === aid) : undefined;
    if (matchedAsset) return matchedAsset.kind === 'image';
    return IMAGE_EXT_RE.test(clip.preview_url || '') || IMAGE_EXT_RE.test(clip.label || '');
  };
  const contextTargetClip = inspectorTab === 'audio' ? activeAudioClip : selectedClip;
  const contextTargetTrackKind: TimelineTrack['kind'] = inspectorTab === 'audio' ? 'audio' : selectedTrackKind;
  const subtitleTrack = safeTracks.find((t) => t.kind === 'subtitle');
  const activeSubtitle = !subtitleTrack?.muted
    ? subtitleTrack?.clips.find(
        (c) => playheadFrame >= c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
      )
    : undefined;

  const toggleMonitorFullscreen = () => {
    const el = previewMonitorRef.current;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (el && el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    } else if (activeVideoClip?.asset_id) {
      window.open(`/preview/${activeVideoClip.asset_id}`, '_blank', 'noopener');
    }
  };

  // Real persisted clip & audio mix values (zero dead local state!)
  const clipTransform = selectedClip?.transform ?? {};
  const posX = Number(clipTransform.x ?? 0);
  const posY = Number(clipTransform.y ?? 0);
  const scalePct = Math.round(Number(clipTransform.scale ?? 1) * 100);
  const rotation = Number(clipTransform.rotation ?? 0);
  const clipOpacity = Math.round(Number(clipTransform.opacity ?? 1) * 100);
  // Active V1 clip applies its own persisted transform on the Broadcast Monitor (never leaks another clip's transform!)
  const activeV1Transform = activeVideoClip?.transform ?? {};
  const activeV1PosX = Number(activeV1Transform.x ?? 0);
  const activeV1PosY = Number(activeV1Transform.y ?? 0);
  const activeV1Scale = Number(activeV1Transform.scale ?? 1);
  const activeV1Rotation = Number(activeV1Transform.rotation ?? 0);
  const activeV1Opacity = Number(activeV1Transform.opacity ?? 1);
  const projectAspectRatio = (() => {
    const raw = String(project.settings.aspect || '16:9');
    const m = raw.match(/(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a > 0 && b > 0) return a / b;
    }
    return 16 / 9;
  })();
  const monitorPad = isMonitorFullscreen ? 8 : 2;
  const availMonW = Math.max(120, monitorViewportSize.w - monitorPad * 2);
  const availMonH = Math.max(80, monitorViewportSize.h - monitorPad * 2);
  const baseFrameW = Math.min(availMonW, availMonH * projectAspectRatio);
  const baseFrameH = baseFrameW / projectAspectRatio;
  const displayFrameW = Math.round(baseFrameW);
  const displayFrameH = Math.round(baseFrameH);
  const activeClipSeekSec = activeVideoClip
    ? Math.max(0, (playheadFrame - activeVideoClip.timeline_start_frame) / tlFps)
    : 0;
  const activeVideoRealAssetId = resolveRealClipAssetId(activeVideoClip);
  const activeVideoResolvedUrl = resolveClipPreviewUrl(activeVideoClip);
  const activeClipPrevisThumb = activeVideoRealAssetId
    ? `/api/v1/assets/${activeVideoRealAssetId}/thumbnail`
    : (activeVideoResolvedUrl || undefined);
  const clipTransition = selectedClip?.transitions?.[0] ?? 'none';
  const clipSpeedVal = selectedClip?.speed ? Number((selectedClip.speed.num / Math.max(1, selectedClip.speed.den)).toFixed(2)) : 1;
  const clipReverse = Boolean(selectedClip?.speed?.reverse);
  const clipEffects = selectedClip?.effects ?? [];
  const activeVideoEffects = activeVideoClip?.effects ?? [];
  const clipKeyframes = selectedClip?.keyframes ?? [];

  const audioCfg = tl?.audio_config ?? { loudness_lufs: -14, sidechain_ducking: true, dialogue_eq: true };
  const audioGain = Math.round(Number(activeAudioClip?.gain ?? 1) * 100);
  const fadeInSec = Number(activeAudioClip?.fade_in_s ?? 0.3);
  const fadeOutSec = Number(activeAudioClip?.fade_out_s ?? 0.4);
  const loudnessTarget = String(audioCfg.loudness_lufs ?? -14);
  const sidechainDucking = audioCfg.sidechain_ducking !== false;
  const dialogueEq = audioCfg.dialogue_eq !== false;

  const lutCssFilter =
    activeLut === 'cinema_teal_orange'
      ? 'contrast(1.1) saturate(1.2) hue-rotate(-6deg)'
      : activeLut === 'cold_noir'
        ? 'contrast(1.18) saturate(0.72) hue-rotate(14deg)'
        : activeLut === 'warm_film'
          ? 'sepia(0.22) saturate(1.15) contrast(1.06)'
          : '';
  const fxCssFilter = [
    activeVideoEffects.includes('bw') ? 'grayscale(1)' : '',
    activeVideoEffects.includes('optical_flare') ? 'brightness(1.08) contrast(0.96)' : '',
    activeVideoEffects.includes('sharpen') ? 'contrast(1.12)' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const combinedBrightness = Math.max(0.25, 1 + color.exposure * 0.25 + color.highlights * 0.1 + color.shadows * 0.12);
  const combinedContrast = Math.max(0.35, 1 + color.contrast * 0.4 + (color.highlights - color.shadows) * 0.12);
  const previewFilter = `brightness(${combinedBrightness.toFixed(2)}) contrast(${combinedContrast.toFixed(2)}) saturate(${Math.max(0, 1 + color.saturation * 0.5).toFixed(2)}) ${lutCssFilter} ${fxCssFilter}`.trim();

  // Distinct real content per Media Bin tab (strictly media-only: video / image / audio)
  const shotBinItems: BinItem[] = (project.shots ?? []).map((s, idx) => {
    const realAssetId = s.asset_id || extractAssetIdFromPreviewUrl(s.preview_url);
    const rawTitle = String(s.title || '').trim();
    const formattedTitle = rawTitle
      ? /^(?:镜|第)/.test(rawTitle)
        ? rawTitle
        : `镜 ${String(idx + 1).padStart(2, '0')} · ${rawTitle}`
      : `镜 ${String(idx + 1).padStart(2, '0')}`;
    return {
      id: s.id,
      asset_id: realAssetId,
      shot_id: s.id,
      label: formattedTitle,
      meta: realAssetId
        ? s.locked
          ? '已锁定满意镜 · 24fps'
          : '已出片分镜 · 24fps'
        : s.locked
          ? '已锁定（待生成画面）· 24fps'
          : '待生成画面 · 24fps',
      tc: formatTimecode(idx * 144, tlFpsInt),
      dur: formatShortDuration(s.duration_frames, tlFpsInt),
      frames: s.duration_frames || 144,
      thumb: s.preview_url || undefined,
      kind: 'video',
      mime: 'video/mp4',
      targetTrack: 'V1',
    };
  });

  const realAudioAssets = uploadedAssets.filter((a) => a.kind === 'audio');
  const realVisualAssets = uploadedAssets.filter((a) => a.kind === 'video' || a.kind === 'image');
  const currentBinItems: BinItem[] =
    binTab === 'shots'
      ? shotBinItems
      : binTab === 'music'
        ? realAudioAssets
        : realVisualAssets;

  const filteredBinItems = currentBinItems.filter(
    (c) =>
      (c.kind === 'video' || c.kind === 'image' || c.kind === 'audio') &&
      (!binSearch || c.label.toLowerCase().includes(binSearch.toLowerCase()) || c.meta.toLowerCase().includes(binSearch.toLowerCase())),
  );

  const handleUploadLocalFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const mediaKind = classifyEditableMediaAsset(file.type, file.name);
    if (!mediaKind) {
      setToast('仅支持导入视频、图片或音频媒体文件，工程包与文档不会进入剪辑素材库', 'warning');
      e.target.value = '';
      return;
    }
    setUploading(true);
    try {
      const mbProbe = mediaKind === 'video' || mediaKind === 'audio' ? await probeMediaWithMediabunny(file) : null;
      const probedFrames = mbProbe?.duration_s ? Math.max(24, Math.round(mbProbe.duration_s * tlFpsInt)) : mediaKind === 'image' ? 120 : 144;
      const probedDim = mbProbe?.width && mbProbe?.height ? `${mbProbe.width}×${mbProbe.height} · ` : '';
      const kindLabel = mediaKind === 'video' ? '视频素材' : mediaKind === 'audio' ? '音频素材' : '图片素材';
      const localObjUrl = mediaKind === 'image' || mediaKind === 'video' ? URL.createObjectURL(file) : undefined;
      if (backendOnline) {
        const res = await narralumeApi.uploadAssetFile(file, project.id);
        const item: BinItem = {
          id: String(res.id || file.name),
          label: file.name,
          meta: `${probedDim}${kindLabel} · 已入库`,
          tc: formatTimecode(probedFrames, tlFpsInt),
          dur: formatShortDuration(probedFrames, tlFpsInt),
          frames: probedFrames,
          thumb: `/api/v1/assets/${String(res.id)}/content`,
          kind: mediaKind,
          mime: file.type || undefined,
          targetTrack: mediaKind === 'audio' ? 'A2' : 'V1',
        };
        setUploadedAssets((prev) => [item, ...prev]);
        setToast(`已上传素材「${file.name}」至主控内容库并可拖入轨道`);
      } else {
        const item: BinItem = {
          id: `local-${Date.now()}`,
          label: file.name,
          meta: `${probedDim}本地${kindLabel}`,
          tc: formatTimecode(probedFrames, tlFpsInt),
          dur: formatShortDuration(probedFrames, tlFpsInt),
          frames: probedFrames,
          thumb: localObjUrl,
          kind: mediaKind,
          mime: file.type || undefined,
          targetTrack: mediaKind === 'audio' ? 'A2' : 'V1',
        };
        setUploadedAssets((prev) => [item, ...prev]);
        setToast(`已载入本地素材「${file.name}」，可双击或拖拽插入轨道`);
      }
    } catch (err) {
      setToast(`上传提示：${formatApiError(err)}`);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleSubtitleFontSizeChange = (nextUiSize: number) => {
    const clamped = Math.max(12, Math.min(28, Math.round(nextUiSize)));
    setSubtitleFontSize(clamped);
    try {
      window.localStorage.setItem(`narralume_sub_size_${project.id}`, String(clamped));
    } catch {
      // ignore storage errors
    }
    const mltSize = Math.round(clamped * 2.8);
    const curTl = project.timeline_data;
    if (!curTl) return;
    const nextTracks: TimelineTrack[] = (curTl.tracks ?? []).map((t) => {
      if (t.kind !== 'subtitle' && t.id !== 'T1' && t.id !== 'T2') return t;
      return {
        ...t,
        font_size: mltSize,
        ui_font_size: clamped,
        clips: (t.clips ?? []).map((c) => ({
          ...c,
          font_size: mltSize,
          ui_font_size: clamped,
        })),
      } as TimelineTrack;
    });
    useStudioStore.setState((s) => ({
      projects: s.projects.map((p) =>
        p.id === project.id && p.timeline_data
          ? { ...p, timeline_data: { ...p.timeline_data, tracks: nextTracks } }
          : p,
      ),
    }));
    if (backendOnline && isBackendProjectId(project.id)) {
      if (subtitleSizeTimerRef.current) clearTimeout(subtitleSizeTimerRef.current);
      const targetProjectId = project.id;
      subtitleSizeTimerRef.current = setTimeout(() => {
        const latestProj = useStudioStore.getState().projects.find((p) => p.id === targetProjectId);
        const latestTracks = latestProj?.timeline_data?.tracks ?? nextTracks;
        void narralumeApi
          .applyTimelineCommand(
            targetProjectId,
            'replace_tracks',
            { tracks: latestTracks, subtitle_font_size: mltSize },
            latestProj?.current_revision,
          )
          .then((res) => {
            useStudioStore.setState((s) => ({
              projects: s.projects.map((p) =>
                p.id === targetProjectId
                  ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline }
                  : p,
              ),
            }));
          })
          .catch((err) => {
            setToast(`保存字幕字号至工程失败：${formatApiError(err)}`);
          });
      }, 240);
    }
  };

  const handleRemoveTrackGaps = async () => {
    const curTl = project.timeline_data;
    if (!curTl) return;
    const targetTrackId = selectedEntry?.track.id || 'V1';
    const targetTrack = safeTracks.find((t) => t.id === targetTrackId);
    if (!targetTrack || (targetTrack.clips ?? []).length === 0) {
      setToast(`当前 ${targetTrackId} 轨道暂无可收拢的片段`);
      return;
    }
    if (targetTrack.locked) {
      setToast(`轨道「${targetTrack.name || targetTrackId}」已锁定，请先解锁后再去间隙`);
      return;
    }
    const nextTracks = removeTrackGapsWithOpenReel(safeTracks, targetTrackId, tlFps);
    const beforeStarts = (targetTrack.clips ?? []).map((c) => `${c.id}:${c.timeline_start_frame}`).join(',');
    const afterTrack = nextTracks.find((t) => t.id === targetTrackId);
    const afterStarts = (afterTrack?.clips ?? []).map((c) => `${c.id}:${c.timeline_start_frame}`).join(',');
    if (beforeStarts === afterStarts) {
      setToast(`当前 ${targetTrackId} 轨道已紧密衔接，无多余间隙`);
      return;
    }
    const nextTl = { ...curTl, tracks: nextTracks };
    useStudioStore.setState((s) => ({
      timelineUndoStack: [...s.timelineUndoStack.slice(-24), curTl],
      timelineRedoStack: [],
      projects: s.projects.map((p) => (p.id === project.id ? { ...p, timeline_data: nextTl } : p)),
    }));
    setToast(`已收拢 ${targetTrackId} 轨道空白间隙（Ctrl+Z 可撤销）`);
    if (backendOnline && isBackendProjectId(project.id)) {
      try {
        let res = await narralumeApi.applyTimelineCommand(
          project.id,
          'remove_gaps',
          { track_id: targetTrackId },
          project.current_revision,
        );
        const srvTrack = (res.timeline?.tracks ?? []).find((t) => t.id === targetTrackId);
        const srvStarts = (srvTrack?.clips ?? []).map((c) => `${c.id}:${c.timeline_start_frame}`).join(',');
        if (srvStarts !== afterStarts) {
          res = await narralumeApi.applyTimelineCommand(
            project.id,
            'replace_tracks',
            { tracks: nextTracks },
            res.revision.id,
          );
        }
        useStudioStore.setState((s) => ({
          projects: s.projects.map((p) =>
            p.id === project.id
              ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline }
              : p,
          ),
        }));
      } catch (err) {
        setToast(`同步去间隙结果失败：${formatApiError(err)}`);
      }
    }
  };

  const handleDispatchAudioJob = async (capability: string, label: string) => {
    const resolvedDialogue = audioDialogueText.trim() || activeSubtitle?.text || activeVideoClip?.label || project.prompt || '叙光对白配音';
    const resolvedPrompt =
      capability === 'audio.music'
        ? audioMusicPrompt.trim() || '电影感原创场景配乐'
        : capability === 'audio.sfx'
          ? audioSfxPrompt.trim() || '画面同步环境氛围音效'
          : resolvedDialogue;

    const isRealAssetId = (id?: string | null): id is string =>
      Boolean(id && id.trim() && !id.startsWith('sub-') && !id.startsWith('local-') && id !== 'clip');
    const videoAssetId =
      (isRealAssetId(activeVideoClip?.asset_id) ? activeVideoClip?.asset_id : undefined) ||
      v1Track?.clips.find((c) => isRealAssetId(c.asset_id))?.asset_id ||
      uploadedAssets.find((a) => a.targetTrack === 'V1' && isRealAssetId(a.id))?.id;
    const audioAssetId =
      (isRealAssetId(activeAudioClip?.asset_id) ? activeAudioClip?.asset_id : undefined) ||
      safeTracks
        .filter((t) => t.kind === 'audio')
        .flatMap((t) => t.clips)
        .find((c) => isRealAssetId(c.asset_id))?.asset_id ||
      uploadedAssets.find((a) => (a.targetTrack === 'A1' || a.targetTrack === 'A2') && isRealAssetId(a.id))?.id;

    let assetIds: string[] = [];
    let resolvedSourceId: string | undefined = audioAssetId || videoAssetId;
    const extraParams: Record<string, unknown> = {};

    if (capability === 'audio.lip') {
      if (!videoAssetId || !audioAssetId) {
        setToast('人物口型同步需要同时具备视频素材（V1 轨）与驱动配音（A1/A2 轨），请先在轨道放置视频与音频片段');
        return;
      }
      assetIds = [videoAssetId, audioAssetId];
      resolvedSourceId = videoAssetId;
      extraParams.video_asset_id = videoAssetId;
      extraParams.audio_asset_id = audioAssetId;
    } else if (capability === 'asr.transcribe') {
      const asrTarget = audioAssetId || videoAssetId;
      if (!asrTarget) {
        setToast('语音转字幕需要时间线中的音频或视频素材，请先导入或放入片段');
        return;
      }
      assetIds = [asrTarget];
      resolvedSourceId = asrTarget;
    } else if (capability === 'audio.sfx') {
      assetIds = videoAssetId ? [videoAssetId] : [];
      resolvedSourceId = videoAssetId;
    } else if (capability === 'audio.mix') {
      const mixTarget = audioAssetId || videoAssetId;
      if (!mixTarget) {
        setToast('请先在时间线放入音频或视频片段后再执行降噪或人声伴奏分离');
        return;
      }
      assetIds = [mixTarget];
      resolvedSourceId = mixTarget;
      extraParams.mode = stemSplitEnabled ? 'roformer' : denoiseEnabled ? 'denoise' : 'loudnorm';
    }

    const params: Record<string, unknown> = {
      gain: audioGain,
      fade_in_sec: fadeInSec,
      fade_out_sec: fadeOutSec,
      loudness_lufs: Number(loudnessTarget),
      denoise: denoiseEnabled,
      stem_split: stemSplitEnabled,
      language: audioLang,
      emotion: audioEmotion,
      shot_id: activeVideoClip?.shot_id,
      timeline_start_frame: playheadFrame,
      text: resolvedDialogue,
      prompt: resolvedPrompt,
      source_asset_id: resolvedSourceId,
      ...extraParams,
    };
    if (backendOnline) {
      try {
        await narralumeApi.createJob(project.id, capability, params, assetIds);
        const modeDesc =
          capability === 'audio.mix'
            ? stemSplitEnabled
              ? '人声与伴奏分轨'
              : denoiseEnabled
                ? '智能语音降噪'
                : '广播级响度均衡'
            : label;
        setToast(`已将「${modeDesc}」提交至音频辅助算力队列（48kHz · ${loudnessTarget} LUFS）`);
        return;
      } catch (err) {
        setToast(`提交「${label}」失败：${formatApiError(err)}`);
        return;
      }
    }
    setToast(`主控未连接，请先启动主控服务后再执行「${label}」`);
  };

  const timelineMarkers = tl?.markers ?? [];
  const snapFrameIfEnabled = (rawFrame: number): number => {
    const clamped = Math.max(0, Math.min(totalFrames, Math.round(rawFrame)));
    if (!snapOn) return clamped;
    const boundaries: number[] = [0, ...timelineMarkers.map((m) => m.frame)];
    for (const trk of safeTracks) {
      for (const c of trk.clips ?? []) {
        boundaries.push(c.timeline_start_frame, c.timeline_start_frame + c.timeline_duration_frames);
      }
    }
    let best = clamped;
    let bestDist = 9;
    for (const b of boundaries) {
      const d = Math.abs(b - clamped);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  };

  const snapMoveFrameIfEnabled = (rawFrame: number): number => {
    const clamped = Math.max(0, Math.round(rawFrame));
    if (!snapOn) return clamped;
    const boundaries: number[] = [0, playheadFrame, ...timelineMarkers.map((m) => m.frame)];
    for (const trk of safeTracks) {
      for (const c of trk.clips ?? []) {
        boundaries.push(c.timeline_start_frame, c.timeline_start_frame + c.timeline_duration_frames);
      }
    }
    let best = clamped;
    let bestDist = 9;
    for (const b of boundaries) {
      const d = Math.abs(b - clamped);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  };

  const applyLayoutPreset = (preset: 'standard' | 'review' | 'timeline' | 'color') => {
    setNativeOpenReelMode(false);
    setLayoutPreset(preset);
    if (preset === 'color') {
      if (inspectorTab !== 'audio') setInspectorTab('video');
    }
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const maxSafeTl = Math.max(200, Math.min(280, Math.floor(vh * 0.31)));
    const nextH =
      preset === 'timeline'
        ? maxSafeTl
        : preset === 'review'
          ? 168
          : preset === 'color'
            ? Math.min(188, Math.floor(vh * 0.22))
            : Math.min(215, Math.floor(vh * 0.26));
    setTimelineHeightPx(nextH);
    try {
      localStorage.setItem('narralume_nle_layout_v1', preset);
      localStorage.setItem('narralume_nle_tl_h_v1', String(nextH));
    } catch {
      // ignore
    }
  };

  const handleSaveStyleBible = async () => {
    const paletteArr = styleColorPalette
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const forbiddenArr = styleForbiddenElements
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const payload = {
      visual_tone: styleVisualTone.trim(),
      lighting_rules: styleLightingRules.trim(),
      lens_language: styleLensLanguage.trim(),
      color_palette: paletteArr,
      forbidden_elements: forbiddenArr,
    };
    if (!backendOnline || !isBackendProjectId(project.id)) {
      setToast('主控服务未连接，已保留当前本地风格圣经草稿', 'warning');
      return;
    }
    setStyleBibleSaving(true);
    try {
      await narralumeApi.updateStyleBible(project.id, payload);
      await selectProject(project.id);
      setToast('已保存项目视觉风格圣经（StyleBible），AI 生成与调色将自动遵循', 'success');
    } catch (err) {
      setToast(`保存风格圣经失败：${formatApiError(err)}`, 'error');
    } finally {
      setStyleBibleSaving(false);
    }
  };

  const handleSplitAtPlayhead = () => {
    if (allClips.length === 0) {
      setToast('当前时间线暂无可分割的片段，请先从左侧导入或载入分镜', 'warning');
      return;
    }
    const unlockedClips = safeTracks.flatMap((t) => (t.locked ? [] : t.clips ?? []));
    const targetClip =
      selectedClip &&
      playheadFrame > selectedClip.timeline_start_frame &&
      playheadFrame < selectedClip.timeline_start_frame + selectedClip.timeline_duration_frames
        ? selectedClip
        : v1Track?.clips.find(
            (c) => playheadFrame > c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
          ) ||
          unlockedClips.find(
            (c) => playheadFrame > c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
          );
    if (!targetClip) {
      setToast('请先将时间线播放头拖到片段中间，再点击分割', 'warning');
      return;
    }
    setSelectedClipId(targetClip.id);
    splitClip(project.id, targetClip.id, playheadFrame);
  };

  const requireSelectedClip = (actionLabel: string) => {
    if (!selectedClip) {
      setToast(`请先在下方时间线中点击选中一个片段，再执行「${actionLabel}」`, 'warning');
      return null;
    }
    return selectedClip;
  };

  const startTimelineSplitterDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = timelineHeightPx;
    let latestH = startH;
    const onMove = (mv: MouseEvent) => {
      latestH = Math.max(180, Math.min(500, Math.round(startH - (mv.clientY - startY))));
      setTimelineHeightPx(latestH);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try {
        localStorage.setItem('narralume_nle_tl_h_v1', String(latestH));
      } catch {
        // ignore
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const gridColsClass =
    layoutPreset === 'review'
      ? 'lg:grid-cols-[216px_1fr_268px]'
      : layoutPreset === 'color'
        ? 'lg:grid-cols-[176px_1fr_420px]'
        : 'lg:grid-cols-[248px_1fr_304px]';

  const handleReinforceTimelineUpdated = (rawTimeline: Record<string, unknown>, revisionId?: string) => {
    const prevTl = project.timeline_data;
    const nextTl = rawTimeline as unknown as TimelineState;
    useStudioStore.setState((s) => ({
      timelineUndoStack: prevTl ? [...s.timelineUndoStack.slice(-24), prevTl] : s.timelineUndoStack,
      timelineRedoStack: [],
      projects: s.projects.map((p) =>
        p.id === project.id
          ? {
              ...p,
              current_revision: revisionId || nextTl?.revision_id || p.current_revision,
              timeline_data: nextTl,
            }
          : p,
      ),
    }));
    if (backendOnline && isBackendProjectId(project.id)) {
      void selectProject(project.id);
    }
  };

  const handleReinforceProjectRefresh = async () => {
    await selectProject(project.id);
    await refreshLibraryAssets(project.id);
  };

  return (
    <AppShell inWorkspace>
      <style>{`
        .nle-previs-stage [data-testid="three-camera-previs"] {
          padding: 6px 8px !important;
          gap: 4px !important;
        }
        .nle-previs-stage [data-testid="three-camera-previs"] > div:nth-child(1),
        .nle-previs-stage [data-testid="three-camera-previs"] > div:nth-child(2) {
          flex-wrap: nowrap !important;
          overflow-x: auto !important;
          scrollbar-width: none !important;
          gap: 4px !important;
          font-size: 10.5px !important;
          padding-bottom: 1px !important;
        }
        .nle-previs-stage [data-testid="three-camera-previs"] > div:nth-child(1)::-webkit-scrollbar,
        .nle-previs-stage [data-testid="three-camera-previs"] > div:nth-child(2)::-webkit-scrollbar {
          display: none !important;
        }
        .nle-previs-stage [data-testid="three-camera-previs"] > div:nth-child(1) > div {
          flex-wrap: nowrap !important;
          flex-shrink: 0 !important;
        }
        .nle-previs-stage [data-testid="three-camera-previs"] > div:nth-child(2) select,
        .nle-previs-stage [data-testid="three-camera-previs"] > div:nth-child(2) label {
          flex-shrink: 0 !important;
          white-space: nowrap !important;
          padding-top: 2px !important;
          padding-bottom: 2px !important;
          font-size: 10.5px !important;
        }
        .nle-previs-stage [data-testid="three-camera-previs"] > div:nth-child(3) {
          min-height: 260px !important;
        }
        .nle-previs-stage [data-testid="maplibre-location-scout"] {
          padding: 6px 8px !important;
          gap: 4px !important;
        }
        .nle-previs-stage [data-testid="maplibre-location-scout"] > div:nth-child(2) {
          flex-wrap: nowrap !important;
          overflow-x: auto !important;
          scrollbar-width: none !important;
        }
        .nle-previs-stage [data-testid="maplibre-location-scout"] > div:nth-child(2) button {
          flex-shrink: 0 !important;
          white-space: nowrap !important;
        }
        .nle-previs-stage .maplibregl-ctrl-group {
          background: rgba(20, 22, 26, 0.84) !important;
          border: 1px solid rgba(255, 255, 255, 0.16) !important;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45) !important;
          backdrop-filter: blur(8px) !important;
          border-radius: 8px !important;
          overflow: hidden !important;
        }
        .nle-previs-stage .maplibregl-ctrl-group button {
          background: transparent !important;
          color: rgba(244, 243, 239, 0.9) !important;
          border-color: rgba(255, 255, 255, 0.12) !important;
          width: 28px !important;
          height: 28px !important;
        }
        .nle-previs-stage .maplibregl-ctrl-group button:hover {
          background: rgba(255, 255, 255, 0.14) !important;
        }
        .nle-previs-stage .maplibregl-ctrl-group button .maplibregl-ctrl-icon {
          filter: invert(1) brightness(1.65) !important;
        }
      `}</style>
      <div className="flex min-h-[calc(100vh-48px)] flex-col bg-[var(--bg)] lg:h-[calc(100vh-48px)] lg:overflow-hidden">
        {/* ONE Razor-Slim 38px Edge-to-Edge Hairline Bar (Layout Presets + Smart Tools) */}
        <div className="flex h-[38px] shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--surface)]/90 px-3 text-[11.5px] [scrollbar-width:none]">
          <div className="flex shrink-0 items-center gap-0.5">
            {(
              [
                ['standard', '标准精剪'],
                ['review', '大屏审片'],
                ['timeline', '多轨时间线'],
                ['color', '调色 · 音画'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-testid={`manual-layout-${id}`}
                onClick={() => applyLayoutPreset(id)}
                className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors ${
                  !nativeOpenReelMode && layoutPreset === id
                    ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                }`}
              >
                {label}
              </button>
            ))}
            {openReelAvailable && (
              <>
                <span className="mx-1 h-3.5 w-px bg-[var(--border-subtle)]" />
                <button
                  type="button"
                  data-testid="manual-openreel-native-toggle"
                  onClick={() => setNativeOpenReelMode((v) => !v)}
                  className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors ${
                    nativeOpenReelMode
                      ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                      : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                  }`}
                >
                  {nativeOpenReelMode ? '← 返回叙光剪辑' : '独立专业工作台'}
                </button>
              </>
            )}
          </div>

          <div
            data-testid="manual-reinforce-strip"
            className="flex shrink-0 items-center gap-0.5"
          >
            {(
              [
                { id: 'transcript', label: '文字剪辑', icon: FileText, testId: 'manual-tool-transcript' },
                { id: 'rough_cut', label: '智能粗剪', icon: Sparkles, testId: 'manual-tool-rough-cut' },
                { id: 'previs', label: '三维预演', icon: Box, testId: 'manual-tool-previs' },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = !nativeOpenReelMode && reinforceTool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={item.testId}
                  onClick={() => toggleReinforceTool(item.id)}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors ${
                    active
                      ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                      : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <input
          ref={otioInputRef}
          type="file"
          accept=".otio,.json"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (!backendOnline) {
              setToast('主控服务未连接，请先启动主控服务后再导入 .otio 工程', 'warning');
              return;
            }
            try {
              const text = await file.text();
              await narralumeApi.importTimelineOtio(project.id, text);
              await selectProject(project.id);
              setNativeOpenReelMode(false);
              setToast(`已导入 .otio 专业时间线工程：${file.name}`, 'success');
            } catch (err) {
              setToast(`OTIO 导入失败：${formatApiError(err)}`, 'error');
            }
          }}
        />
        {nativeOpenReelMode ? (
          <div data-testid="native-openreel-studio-container" className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 py-1.5 text-[11.5px]">
              <span className="text-[var(--muted)]">
                <strong className="text-[var(--text)]">工程互通指引（《{project.title}》）：</strong>
                ① 点右侧「导出 .otio 工程」保存当前时间线 → ② 在下方 OpenReel 导入或拖入本地素材精剪 → ③ 剪完导出后再点「导入回叙光」同步时间线。
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setExportDefaultFormat('otio');
                    setExportOpen(true);
                  }}
                  className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-0.5 text-[var(--text)] hover:border-[var(--accent)]"
                >
                  导出 .otio 工程
                </button>
                <button
                  type="button"
                  onClick={() => otioInputRef.current?.click()}
                  className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-0.5 text-[var(--text)] hover:border-[var(--accent)]"
                >
                  导入回叙光
                </button>
                <a
                  href="/openreel-studio/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-0.5 text-[var(--accent)] hover:border-[var(--accent)]"
                >
                  新标签全屏打开 ↗
                </a>
              </div>
            </div>
            <iframe
              src="/openreel-studio/"
              title="OpenReel 原生专业非编引擎"
              className="min-h-[560px] flex-1 w-full bg-[#0f1014]"
              allow="clipboard-read; clipboard-write"
            />
          </div>
        ) : (
        <>
        {/* Top Half: True Edge-to-Edge CapCut Pro / DaVinci Resolve 3-Column NLE Stage */}
        <div className="relative min-h-0 flex-1">
        <div className={`grid h-full min-h-0 grid-cols-1 gap-0 ${gridColsClass}`}>
          {/* Left Media Bin (Edge-to-edge hairline pane) */}
          <aside className="studio-pane flex min-h-0 flex-col overflow-hidden border-b border-[var(--border-subtle)] p-2.5 lg:border-b-0 lg:border-r">
            <input
              ref={uploadInputRef}
              type="file"
              accept="video/*,audio/*,image/*"
              onChange={handleUploadLocalFile}
              className="hidden"
            />
            <div role="tablist" aria-label="媒体库分类" className="mb-2.5 flex items-center gap-0.5 rounded-lg bg-[var(--bg)] p-1 text-[11.5px]">
              {[
                { id: 'media', label: '素材' },
                { id: 'shots', label: '镜头' },
                { id: 'music', label: '音乐' },
                { id: 'packs', label: '角色包' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={binTab === t.id}
                  data-testid={`manual-bin-tab-${t.id}`}
                  onClick={() => setBinTab(t.id as 'media' | 'shots' | 'music' | 'packs')}
                  className={`flex-1 whitespace-nowrap rounded-md px-1 py-1 font-medium transition-colors ${
                    binTab === t.id ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="mb-2.5 flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
                <input
                  type="search"
                  value={binSearch}
                  onChange={(e) => setBinSearch(e.target.value)}
                  placeholder={
                    binTab === 'shots'
                      ? '搜索分镜'
                      : binTab === 'music'
                        ? '搜索配乐/音效'
                        : binTab === 'packs'
                          ? '搜索角色/道具/场景包'
                          : '搜索素材'
                  }
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] py-1.5 pl-8 pr-2.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                />
              </div>
              {(binTab === 'media' || binTab === 'music') && (
                <button
                  type="button"
                  data-testid="manual-upload-btn"
                  disabled={uploading}
                  onClick={() => uploadInputRef.current?.click()}
                  title={uploading ? '正在上传本地素材至内容库，请稍候…' : '上传本地视频/音频/图片素材'}
                  className="flex h-[32px] shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-45"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>{uploading ? '上传中' : '导入'}</span>
                </button>
              )}
              {binTab === 'packs' && (
                <Link
                  to="/media?tab=packs"
                  data-testid="manual-bin-add-pack-link"
                  title="前往角色与视觉参考库新建或批量管理角色/道具/场景包"
                  className="flex h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--accent)]/55 bg-[var(--accent-soft)] px-2.5 text-[11.5px] font-medium text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                >
                  <span>+ 角色包</span>
                </Link>
              )}
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
              {binTab === 'packs' ? (() => {
                const q = binSearch.trim().toLowerCase();
                const filteredPacks = studioPacks.filter((pk) => {
                  if (!q) return true;
                  const catLabel = MANUAL_PACK_META[pk.pack_type]?.label || '';
                  return (
                    pk.name.toLowerCase().includes(q) ||
                    (pk.description || '').toLowerCase().includes(q) ||
                    catLabel.toLowerCase().includes(q)
                  );
                });
                if (packsLoading && studioPacks.length === 0) {
                  return (
                    <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg)]/40 px-3 py-6 text-center text-[11.5px] text-[var(--muted)]">
                      正在同步全站角色与场景参考包…
                    </div>
                  );
                }
                if (filteredPacks.length === 0) {
                  return (
                    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg)]/40 px-3 py-6 text-center text-[11.5px] text-[var(--muted)]">
                      <span>
                        {!backendOnline
                          ? '连接主控服务后即可在此调用角色、道具与场景参考包'
                          : q
                            ? '未找到匹配的对象参考包'
                            : '暂无角色、道具或场景参考包'}
                      </span>
                      <Link
                        to="/media?tab=packs"
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/55 bg-[var(--accent-soft)] px-3 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                      >
                        <span>+ 角色包</span>
                      </Link>
                    </div>
                  );
                }
                return filteredPacks.map((pack) => {
                  const meta = MANUAL_PACK_META[pack.pack_type] || MANUAL_PACK_META.character;
                  const PackIcon = meta.icon;
                  const coverAssetId = pack.ref_asset_ids?.[0];
                  const coverUrl = coverAssetId ? `/api/v1/assets/${coverAssetId}/content` : undefined;
                  const isSelectedPack =
                    selectedStudioObject?.kind === 'pack' && selectedStudioObject.id === pack.id;
                  return (
                    <button
                      key={pack.id}
                      type="button"
                      data-testid={`manual-bin-pack-card-${pack.id}`}
                      title="点击在右侧原地打开对象操控台（调锁脸强度、服装造型、声线表情或直接生成新镜头）"
                      onClick={() =>
                        inspectStudioObject({
                          kind: 'pack',
                          id: pack.id,
                          packType: pack.pack_type,
                          name: pack.name,
                          projectId: project.id,
                          pack,
                        })
                      }
                      className={`group flex w-full items-center gap-2.5 rounded-xl border p-2 text-left transition-colors ${
                        isSelectedPack
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70 ring-1 ring-[var(--accent)]/35'
                          : 'border-[var(--border-subtle)] bg-[var(--bg)]/55 hover:border-[var(--accent)]/60'
                      }`}
                    >
                      <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#151515]">
                        {coverUrl ? (
                          <MediaPreview compact src={coverUrl} alt={pack.name} className="h-full w-full object-cover" />
                        ) : (
                          <PackIcon className="h-4.5 w-4.5 text-[var(--accent)]" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[12px] font-medium text-[var(--text)]" title={pack.name}>
                            {pack.name}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--accent)]">
                            <PackIcon className="h-2.5 w-2.5" />
                            <span>{meta.label}</span>
                          </span>
                          <span className="truncate text-[10px] text-[var(--muted-dim)]">
                            {pack.ref_asset_ids?.length ? `${pack.ref_asset_ids.length} 张参考图` : '点击原地精调'}
                          </span>
                        </div>
                      </div>
                      <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--muted)] transition group-hover:text-[var(--accent)]" />
                    </button>
                  );
                });
              })() : filteredBinItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg)]/40 px-3 py-6 text-center text-[11.5px] text-[var(--muted)]">
                  <span>
                    {binTab === 'music'
                      ? '当前暂无配乐或音频素材'
                      : binTab === 'shots'
                        ? '当前暂无项目分镜'
                        : '当前暂无本地导入素材'}
                  </span>
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {binTab === 'music' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setBinTab('media');
                            uploadInputRef.current?.click();
                          }}
                          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          导入本地音频
                        </button>
                        <button
                          type="button"
                          onClick={() => setInspectorTab('audio')}
                          className="rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)]"
                        >
                          去 AI 生成配乐
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => uploadInputRef.current?.click()}
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        导入本地素材
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                filteredBinItems.map((clip) => (
                  <DraggableBinClip
                    key={clip.id}
                    clip={clip}
                    onQuickAdd={() => {
                      const resolvedAssetId = clip.shot_id
                        ? clip.asset_id || extractAssetIdFromPreviewUrl(clip.thumb) || ''
                        : clip.id;
                      if (clip.shot_id && !resolvedAssetId) {
                        setToast(`分镜「${clip.label}」尚未生成可用画面资产，请先生成分镜画面后再插入轨道`);
                        return;
                      }
                      appendClipToTrack(project.id, clip.targetTrack, {
                        asset_id: resolvedAssetId,
                        shot_id: clip.shot_id,
                        label: clip.label,
                        duration_frames: clip.frames,
                        preview_url: clip.thumb,
                      });
                    }}
                  />
                ))
              )}
            </div>
          </aside>

          {/* Center Full-Bleed Broadcast Monitor (Edge-to-edge dark cinema stage) */}
          <section className="flex min-h-0 flex-col justify-between overflow-hidden bg-[var(--preview)]">
            <div
              ref={previewMonitorRef}
              className={`relative flex min-h-[180px] flex-1 flex-col overflow-hidden bg-[var(--preview)] ${
                isMonitorFullscreen ? 'h-screen w-screen bg-[#090A0D]' : ''
              }`}
            >
              {/* Slim 32px Integrated Monitor Control Bar (Zero double box border) */}
              <div className="flex h-8 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-white/[0.07] bg-black/35 px-2.5 text-[11px] text-[#E5E7EB]">
                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                  {previsOpen === 'none' ? (
                    <>
                      <span className="min-w-0 max-w-[136px] truncate rounded-full bg-white/10 px-2 py-0.5 text-[10.5px] text-white/90">
                        {activeVideoClip
                          ? formatFriendlyAssetName({ original_name: activeVideoClip.label || 'V1 主画面' })
                          : '主画面监看'}
                        {activeLut !== 'none' ? ' · LUT' : ''}
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border border-white/15 bg-black/40 px-1.5 py-0.5 text-[10.5px]">
                        <button
                          type="button"
                          onClick={() => {
                            setMonitorZoom((z) => {
                              const next = Math.max(0.5, Number((z - 0.25).toFixed(2)));
                              if (next <= 1) setMonitorPan({ x: 0, y: 0 });
                              return next;
                            });
                          }}
                          className="shrink-0 whitespace-nowrap px-1 text-white/75 hover:text-white"
                          title="缩小监看画面"
                        >
                          −
                        </button>
                        <button
                          type="button"
                          data-testid="monitor-zoom-reset"
                          onClick={() => {
                            setMonitorZoom(1);
                            setMonitorPan({ x: 0, y: 0 });
                          }}
                          className="timecode shrink-0 whitespace-nowrap px-1 text-white hover:text-[var(--accent)]"
                          title="复位至适应窗口（双击画面也可复位）"
                        >
                          {monitorZoom === 1 ? '适应' : `${Math.round(monitorZoom * 100)}%`}
                        </button>
                        <button
                          type="button"
                          onClick={() => setMonitorZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                          className="shrink-0 whitespace-nowrap px-1 text-white/75 hover:text-white"
                          title="放大监看画面（放大后可拖拽平移）"
                        >
                          +
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowSubtitleOverlay((v) => !v)}
                        title={showSubtitleOverlay ? '隐藏监看字幕叠层' : '显示监看字幕叠层'}
                        className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] transition ${
                          showSubtitleOverlay
                            ? 'border-white/20 bg-white/10 text-white/90 hover:border-white/40'
                            : 'border-white/10 bg-transparent text-white/45 hover:text-white/80'
                        }`}
                      >
                        字幕{showSubtitleOverlay ? '开' : '关'}
                      </button>
                    </>
                  ) : (
                    <span className="truncate whitespace-nowrap text-[11px] text-white/75">
                      {previsOpen === '2d'
                        ? '2D 遮罩画布（滚轮缩放 · Alt+拖拽平移）'
                        : previsOpen === '3d'
                          ? '3D 机位预演（左键旋转 · 滚轮缩放）'
                          : '外景动线地图（拖拽平移 · 滚轮缩放）'}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <div className="flex shrink-0 items-center gap-0.5 rounded-full bg-white/10 p-0.5 text-[11px] text-[#F2F4F8]">
                    {[
                      { id: 'none', label: '画面' },
                      { id: '2d', label: '2D 蒙版' },
                      { id: '3d', label: '3D 机位' },
                      { id: 'map', label: '外景图' },
                    ].map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setPrevisOpen(m.id as 'none' | '2d' | '3d' | 'map')}
                        className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 transition-colors ${
                          previsOpen === m.id ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'text-[#B7BDC8] hover:text-white'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={toggleMonitorFullscreen}
                    title={isMonitorFullscreen ? '退出全屏 (Esc)' : '全屏监看预览'}
                    aria-label={isMonitorFullscreen ? '退出全屏' : '全屏监看预览'}
                    className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-white/15 bg-white/8 px-2 py-0.5 text-[10.5px] text-white/85 hover:border-white/35 hover:text-white"
                  >
                    {isMonitorFullscreen ? (
                      <>
                        <Minimize2 className="h-3 w-3" />
                        <span>退出全屏</span>
                      </>
                    ) : (
                      <Maximize2 className="h-3 w-3" />
                    )}
                  </button>
                </div>
              </div>

              {/* Dynamic Viewport Stage — GPU transform zoom & drag-pan in 画面 mode, zero scrollbar clipping! */}
              <div
                ref={monitorViewportRef}
                onMouseDown={(e) => {
                  if (previsOpen !== 'none' || monitorZoom <= 1) return;
                  monitorPanDragRef.current = {
                    active: true,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: monitorPan.x,
                    origY: monitorPan.y,
                  };
                }}
                onMouseMove={(e) => {
                  if (!monitorPanDragRef.current.active) return;
                  const maxPanX = Math.max(40, (displayFrameW * (monitorZoom - 1)) / 2 + 80);
                  const maxPanY = Math.max(40, (displayFrameH * (monitorZoom - 1)) / 2 + 80);
                  const nx = Math.max(-maxPanX, Math.min(maxPanX, monitorPanDragRef.current.origX + (e.clientX - monitorPanDragRef.current.startX)));
                  const ny = Math.max(-maxPanY, Math.min(maxPanY, monitorPanDragRef.current.origY + (e.clientY - monitorPanDragRef.current.startY)));
                  setMonitorPan({ x: nx, y: ny });
                }}
                onMouseUp={() => {
                  monitorPanDragRef.current.active = false;
                }}
                onMouseLeave={() => {
                  monitorPanDragRef.current.active = false;
                }}
                onDoubleClick={() => {
                  if (previsOpen === 'none') {
                    setMonitorZoom(1);
                    setMonitorPan({ x: 0, y: 0 });
                  }
                }}
                className={`relative flex min-h-0 flex-1 w-full overflow-hidden ${
                  previsOpen === 'none'
                    ? monitorZoom > 1
                      ? 'cursor-grab items-center justify-center active:cursor-grabbing'
                      : 'items-center justify-center'
                    : 'items-stretch justify-stretch'
                }`}
              >
              {previsOpen === 'none' ? (
                activeVideoClip ? (
                  <div
                    data-testid="manual-video-stage-frame"
                    style={{
                      width: `${displayFrameW}px`,
                      height: `${displayFrameH}px`,
                      transformOrigin: 'center center',
                      transform: `translate(${monitorPan.x}px, ${monitorPan.y}px) scale(${monitorZoom})`,
                    }}
                    className="relative shrink-0 overflow-hidden rounded-md bg-black shadow-[0_0_0_1px_rgba(255,255,255,0.12)] transition-transform duration-75"
                  >
                    <MediaPreview
                      src={
                        useProxyMode && activeVideoResolvedUrl && /\/api\/v1\/assets\/[^/?#]+\/content$/i.test(activeVideoResolvedUrl)
                          ? `${activeVideoResolvedUrl}?variant=proxy`
                          : activeVideoResolvedUrl
                      }
                      alt={activeVideoClip.label || '主画面预览'}
                      playing={playing}
                      muted={previewMuted}
                      seekTimeSec={activeClipSeekSec}
                      style={{
                        filter: previewFilter,
                        opacity: activeV1Opacity,
                        transformOrigin: 'center center',
                        transform: `translate(${activeV1PosX}px, ${activeV1PosY}px) scale(${activeV1Scale}) rotate(${activeV1Rotation}deg)`,
                      }}
                      className="h-full w-full object-contain transition-transform duration-100"
                    />
                    {activeAudioPlaybackClips.map((ac) => (
                      <SyncedTimelineAudio
                        key={`${ac.trackId}-${ac.clipId}`}
                        src={ac.src}
                        playing={playing}
                        muted={previewMuted}
                        seekTimeSec={ac.offsetSec}
                        volume={ac.gain}
                      />
                    ))}
                    {activeOverlayClip && (() => {
                      const ovT = activeOverlayClip.transform ?? {};
                      const ovPip = activeOverlayClip.pip;
                      const ovOpacity = Number(ovPip?.opacity ?? ovT.opacity ?? 1);
                      const ovPosX = Number(ovT.x ?? 0);
                      const ovPosY = Number(ovT.y ?? 0);
                      const ovScale = Number(ovT.scale ?? 1);
                      const ovRot = Number(ovT.rotation ?? 0);
                      const ovUrl = resolveClipPreviewUrl(activeOverlayClip);
                      const hasPipBox = Boolean(
                        ovPip &&
                          (typeof ovPip.x === 'number' ||
                            typeof ovPip.y === 'number' ||
                            typeof ovPip.width === 'number' ||
                            typeof ovPip.height === 'number'),
                      );
                      const normPct = (v: number | undefined, fallback: number) => {
                        if (typeof v !== 'number' || !Number.isFinite(v)) return `${fallback}%`;
                        return `${v <= 1 && v >= 0 ? v * 100 : v}%`;
                      };
                      const boxStyle: React.CSSProperties = hasPipBox
                        ? {
                            left: normPct(ovPip?.x, 0),
                            top: normPct(ovPip?.y, 0),
                            width: normPct(ovPip?.width, 100),
                            height: normPct(ovPip?.height, 100),
                            opacity: ovOpacity,
                            transformOrigin: 'center center',
                            transform: `translate(${ovPosX}px, ${ovPosY}px) scale(${ovScale}) rotate(${ovRot}deg)`,
                          }
                        : {
                            opacity: ovOpacity,
                            transformOrigin: 'center center',
                            transform: `translate(${ovPosX}px, ${ovPosY}px) scale(${ovScale}) rotate(${ovRot}deg)`,
                          };
                      return (
                        <div
                          data-testid="manual-v2-overlay"
                          style={boxStyle}
                          className={`pointer-events-none absolute flex items-center justify-center ${hasPipBox ? '' : 'inset-0'}`}
                        >
                          {ovUrl ? (
                            <img
                              src={ovUrl}
                              alt={activeOverlayClip.label}
                              className="h-full w-full object-contain drop-shadow-[0_4px_14px_rgba(0,0,0,0.45)]"
                            />
                          ) : (
                            <div className="rounded-xl border border-white/25 bg-black/55 px-4 py-2 text-[14px] font-semibold tracking-wide text-white backdrop-blur-sm">
                              {activeOverlayClip.text || activeOverlayClip.label}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    {activeVideoEffects.includes('vignette') && (
                      <div
                        className="pointer-events-none absolute inset-0"
                        style={{ background: 'radial-gradient(circle, transparent 54%, rgba(0,0,0,0.62) 100%)' }}
                      />
                    )}
                    {activeVideoEffects.includes('film_grain') && (
                      <div
                        className="pointer-events-none absolute inset-0 opacity-20 mix-blend-overlay"
                        style={{ backgroundImage: 'radial-gradient(rgba(255,255,255,0.45) 1px, transparent 0)', backgroundSize: '3px 3px' }}
                      />
                    )}
                    {showSubtitleOverlay && activeSubtitle?.text && (
                      <div
                        data-testid="manual-live-subtitle"
                        style={{
                          fontSize: `${Math.max(10, Math.min(20, Math.round(Math.min(subtitleFontSize, displayFrameH * 0.056))))}px`,
                          lineHeight: 1.32,
                        }}
                        className="pointer-events-none absolute bottom-[3.5%] left-1/2 line-clamp-2 max-w-[92%] -translate-x-1/2 rounded-md bg-black/58 px-2.5 py-0.5 text-center font-medium text-white shadow-sm backdrop-blur-xs"
                      >
                        {activeSubtitle.text}
                      </div>
                    )}
                    {showSafeArea && (
                      <div
                        data-testid="manual-safe-area-guide"
                        className="pointer-events-none absolute inset-[5%] rounded-sm border border-dashed border-white/65"
                      >
                        <div className="absolute inset-[5%] border border-dotted border-white/40" />
                        <span className="absolute right-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white/90">
                          字幕安全区 90% / 80%
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex max-w-[420px] flex-col items-center justify-center gap-3 px-6 text-center text-white">
                    <div className="text-[15.5px] font-semibold">专业多轨时间线已就绪</div>
                    <p className="text-[12px] leading-relaxed text-white/65">
                      当前 V1 视频轨为空。你可以点击左侧导入本地素材，或一键把项目分镜装入时间线开始剪辑、调色与配音。
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => uploadInputRef.current?.click()}
                        className="rounded-full bg-white px-4 py-1.5 text-[12px] font-semibold text-[#111110] hover:bg-white/90"
                      >
                        导入视频/音频素材
                      </button>
                      {shotBinItems.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const readyShots = shotBinItems
                              .map((sb) => ({
                                sb,
                                resolvedAssetId: sb.asset_id || extractAssetIdFromPreviewUrl(sb.thumb) || '',
                              }))
                              .filter((x) => Boolean(x.resolvedAssetId));
                            if (readyShots.length === 0) {
                              setToast('当前项目分镜均尚未生成可用画面资产，请先生成画面或导入本地素材后再载入时间线');
                              return;
                            }
                            for (const { sb, resolvedAssetId } of readyShots) {
                              appendClipToTrack(project.id, 'V1', {
                                asset_id: resolvedAssetId,
                                shot_id: sb.shot_id || sb.id,
                                label: sb.label,
                                duration_frames: sb.frames,
                                preview_url: sb.thumb,
                              });
                            }
                            const skipped = shotBinItems.length - readyShots.length;
                            setToast(
                              skipped > 0
                                ? `已将 ${readyShots.length} 个已出片分镜载入 V1 轨道（跳过 ${skipped} 个尚未生成画面的分镜）`
                                : `已将全部 ${readyShots.length} 个项目分镜依次载入 V1 轨道`,
                            );
                          }}
                          className="rounded-full border border-white/25 bg-white/10 px-4 py-1.5 text-[12px] text-white hover:bg-white/20"
                        >
                          一键载入 {shotBinItems.length} 个项目分镜
                        </button>
                      )}
                    </div>
                    {showSafeArea && (
                      <div
                        data-testid="manual-safe-area-guide"
                        className="pointer-events-none absolute inset-[5%] rounded-sm border border-dashed border-white/65"
                      >
                        <div className="absolute inset-[5%] border border-dotted border-white/40" />
                        <span className="absolute right-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white/90">
                          字幕安全区 90% / 80%
                        </span>
                      </div>
                    )}
                  </div>
                )
              ) : (
                <div className="nle-previs-stage h-full min-h-[300px] w-full">
                  <StudioPrevisTools
                    activeTool={previsOpen}
                    fillHeight
                    aspectRatio={projectAspectRatio}
                    sourceImageUrl={activeClipPrevisThumb}
                    onAnchorChange={(anchor) => {
                      const sid = activeVideoClip?.shot_id;
                      if (sid) {
                        updateShot(project.id, sid, { camera: { ...(project.shots?.find((s) => s.id === sid)?.camera || {}), sam3_anchor: anchor } });
                        setToast(`已将 2D 主体蒙版锚点 (${Math.round(anchor.x)}, ${Math.round(anchor.y)}) 绑定到当前镜头`);
                      }
                    }}
                    onExportMaskPng={async (dataUrl, bbox) => {
                      const sid = activeVideoClip?.shot_id;
                      try {
                        let maskId = `local-mask-${Date.now()}`;
                        if (backendOnline) {
                          const resp = await fetch(dataUrl);
                          const blob = await resp.blob();
                          const file = new File([blob], `nle_mask_${Date.now()}.png`, { type: 'image/png' });
                          const uploaded = await narralumeApi.uploadAssetFile(file, project.id);
                          if (uploaded?.id) maskId = String(uploaded.id);
                        }
                        if (sid) {
                          await updateShot(project.id, sid, {
                            camera: {
                              ...(project.shots?.find((s) => s.id === sid)?.camera || {}),
                              mask_asset_id: maskId,
                              mask_bbox: bbox,
                            },
                          });
                        }
                        setToast('已保存局部涂抹选区至当前镜头，可在工坊重绘/去物时自动带入', 'success');
                      } catch (err) {
                        setToast(`保存局部选区失败：${formatApiError(err)}`, 'error');
                      }
                    }}
                    onMotionTrackChange={(points) => {
                      const sid = activeVideoClip?.shot_id;
                      if (sid) {
                        void updateShot(project.id, sid, {
                          camera: {
                            ...(project.shots?.find((s) => s.id === sid)?.camera || {}),
                            motion_track_coords: points,
                          },
                        });
                      } else if (activeVideoClip) {
                        updateClip(project.id, activeVideoClip.id, {
                          keyframes: points.map((pt, i) => ({
                            frame: Math.round((i / Math.max(1, points.length - 1)) * activeVideoClip.timeline_duration_frames),
                            x: pt.x,
                            y: pt.y,
                          })),
                        });
                      }
                      setToast(`已记录 ${points.length} 个 2D 动作轨迹控制点到当前片段`, 'success');
                    }}
                    onCropBoxChange={(box) => {
                      const sid = activeVideoClip?.shot_id;
                      if (sid) {
                        void updateShot(project.id, sid, {
                          camera: {
                            ...(project.shots?.find((s) => s.id === sid)?.camera || {}),
                            crop_box: box,
                          },
                        });
                      }
                      if (activeVideoClip && box.nw && box.nh && box.nw > 0 && box.nh > 0) {
                        const zoomScale = Number(Math.min(3, Math.max(1, 1 / Math.max(box.nw, box.nh))).toFixed(2));
                        updateClip(project.id, activeVideoClip.id, {
                          transform: { ...(activeVideoClip.transform || {}), scale: zoomScale },
                        });
                      }
                      setToast(`已锁定裁剪框 (${Math.round(box.w)}×${Math.round(box.h)}) 并同步构图比例`, 'success');
                    }}
                    onCameraPresetChange={(preset, cfg) => {
                      const sid = activeVideoClip?.shot_id;
                      if (sid) {
                        updateShot(project.id, sid, {
                          camera: { ...(project.shots?.find((s) => s.id === sid)?.camera || {}), ...(cfg || {}), shot_size: preset },
                        });
                        setToast(`已将完整 3D 导演机位（${preset}${cfg?.lens_mm ? ` · ${cfg.lens_mm}mm` : ''}）写入当前镜头`);
                      }
                    }}
                  />
                </div>
              )}
              </div>

              {/* Compact Transport Bar inside Fullscreen Video Mode */}
              {isMonitorFullscreen && previsOpen === 'none' && (
                <div className="flex shrink-0 items-center gap-3 border-t border-white/10 bg-[#0B0C0F]/95 px-4 py-2 text-[12px] text-white">
                  <button
                    type="button"
                    onClick={() => setPlaying(!playing)}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-white/15 hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                  >
                    {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  </button>
                  <span className="timecode whitespace-nowrap text-white/85">
                    {formatTimecode(playheadFrame, tlFpsInt)} / {formatTimecode(totalFrames, tlFpsInt)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={totalFrames}
                    value={playheadFrame}
                    onChange={(e) => setPlayheadFrame(snapFrameIfEnabled(Number(e.target.value)))}
                    aria-label="全屏播放头帧位置"
                    className="h-1.5 flex-1 cursor-pointer accent-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={() => setPreviewMuted((m) => !m)}
                    className="rounded p-1 text-white/75 hover:text-white"
                  >
                    {previewMuted ? <VolumeX className="h-4 w-4 text-[var(--accent)]" /> : <Volume2 className="h-4 w-4" />}
                  </button>
                </div>
              )}
            </div>

            <div className="shrink-0 space-y-1 border-t border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-1.5">
              <input
                type="range"
                min={0}
                max={totalFrames}
                value={playheadFrame}
                onChange={(e) => setPlayheadFrame(snapFrameIfEnabled(Number(e.target.value)))}
                aria-label="播放头帧位置"
                className="h-1 w-full cursor-pointer accent-[var(--accent)]"
              />
              <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--muted)]">
                <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[11px]">
                    {String(project.settings.aspect || '16:9')}
                  </span>
                  <span data-testid="manual-playhead-tc" className="timecode whitespace-nowrap text-[var(--text)]">
                    {formatTimecode(playheadFrame, tlFpsInt)}{' '}
                    <span className="text-[var(--muted-dim)]">/ {formatTimecode(totalFrames, tlFpsInt)}</span>
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                  <button type="button" onClick={() => setPlayheadFrame((f) => Math.max(0, f - 24))} title="后退 1 秒" className="hover:text-[var(--text)]">
                    <SkipBack className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    data-testid="manual-play-btn"
                    onClick={() => setPlaying(!playing)}
                    title="播放 / 暂停 (Space)"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                  >
                    {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  </button>
                  <button type="button" onClick={() => setPlayheadFrame((f) => Math.min(totalFrames, f + 24))} title="前进 1 秒" className="hover:text-[var(--text)]">
                    <SkipForward className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 pr-1">
                  <button
                    type="button"
                    onClick={() => otioInputRef.current?.click()}
                    className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                  >
                    <Upload className="h-3 w-3" />
                    <span>导入工程</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportDefaultFormat('otio');
                      setExportOpen(true);
                    }}
                    className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <Download className="h-3 w-3" />
                    <span>渲染导出</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMuted((m) => !m)}
                    title={previewMuted ? '取消静音' : '静音预览'}
                    aria-label={previewMuted ? '取消静音' : '静音预览'}
                    className="shrink-0 rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                  >
                    {previewMuted ? <VolumeX className="h-4 w-4 text-[var(--accent)]" /> : <Volume2 className="h-4 w-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={toggleMonitorFullscreen}
                    title="全屏监看预览"
                    aria-label="全屏监看预览"
                    className="shrink-0 rounded p-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                  >
                    <Maximize2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Right Inspector Panel (Edge-to-edge hairline pane) */}
          <aside
            data-testid="manual-inspector-aside"
            className={`studio-pane flex min-h-0 flex-col overflow-y-auto border-t border-[var(--border-subtle)] p-2.5 lg:border-l lg:border-t-0 ${
              layoutPreset === 'color' ? 'bg-[var(--surface)]' : ''
            }`}
          >
            <div role="tablist" aria-label="属性面板分类" className="mb-3 flex shrink-0 items-center gap-1 rounded-lg bg-[var(--bg)] p-1 text-[12px]">
              {[
                { id: 'video', label: '画面' },
                { id: 'audio', label: '声音' },
                { id: 'subtitle', label: '字幕' },
                { id: 'brand', label: '品牌' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === tab.id}
                  data-testid={`manual-inspector-tab-${tab.id}`}
                  onClick={() => setInspectorTab(tab.id as 'video' | 'audio' | 'subtitle' | 'brand')}
                  className={`flex-1 rounded-md py-1 font-medium transition-colors ${
                    inspectorTab === tab.id ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {contextTargetClip &&
              contextTargetTrackKind !== 'subtitle' &&
              (inspectorTab === 'video' || inspectorTab === 'audio' || (inspectorTab === 'brand' && selectedTrackKind === 'graphic')) && (() => {
                const targetAssetId = resolveRealClipAssetId(contextTargetClip);
                const targetMediaKind: 'image' | 'video' | 'audio' =
                  contextTargetTrackKind === 'audio'
                    ? 'audio'
                    : isClipImage(contextTargetClip)
                      ? 'image'
                      : 'video';
                const targetMatchedAsset = targetAssetId ? uploadedAssets.find((a) => a.id === targetAssetId) : undefined;
                const targetInspectorId = targetAssetId || contextTargetClip.id;
                const isInspectingClip =
                  selectedStudioObject?.kind === 'asset' && selectedStudioObject.id === targetInspectorId;
                return (
                <div className="mb-3 shrink-0 space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2">
                  <div className="flex items-center justify-between gap-1.5 text-[10.5px] text-[var(--muted)]">
                    <span className="min-w-0 truncate">
                      当前片段 ·{' '}
                      <strong className="text-[var(--text)]">
                        {formatFriendlyAssetName({ original_name: contextTargetClip.label })}
                      </strong>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-1.5 py-0.5 text-[9.5px] text-[var(--muted)]">
                        {targetMediaKind === 'audio'
                          ? '音频'
                          : targetMediaKind === 'image'
                            ? '图片'
                            : '视频'}
                      </span>
                      <button
                        type="button"
                        data-testid="manual-open-object-inspector-btn"
                        title="原地打开完整对象操控台（AI 读图诊断 / 9:16 智能构图 / 4K 超分 / 配音口型 / 存入角色包）"
                        onClick={() =>
                          inspectStudioObject({
                            kind: 'asset',
                            id: targetInspectorId,
                            mediaKind: targetMediaKind,
                            name: formatFriendlyAssetName({ original_name: contextTargetClip.label }),
                            previewUrl:
                              contextTargetClip.preview_url ||
                              (targetAssetId ? `/api/v1/assets/${targetAssetId}/content` : undefined),
                            mime: targetMatchedAsset?.mime,
                            projectId: project.id,
                          })
                        }
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
                          isInspectingClip
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'border-[var(--accent)]/55 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]'
                        }`}
                      >
                        <SlidersHorizontal className="h-2.5 w-2.5" />
                        <span>完整操控台</span>
                      </button>
                    </div>
                  </div>
                  <ContextualActionBar
                    compact
                    projectId={project.id}
                    objectType={targetMediaKind}
                    assetId={targetAssetId}
                    shotId={contextTargetClip.shot_id}
                    previewUrl={contextTargetClip.preview_url || undefined}
                    label={contextTargetClip.label}
                  />
                </div>
                );
              })()}

            {inspectorTab === 'video' ? (
              <div className="flex flex-col gap-3.5 text-[12px]">
                {/* Group 1 (Default Expanded): Transform, Entrance Transition & Playback Speed */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 font-medium text-[var(--text)]">
                    <span className="min-w-0 truncate">变换与入场转场</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="manual-add-keyframe-btn"
                        onClick={() => {
                          const clip = requireSelectedClip('当前帧打点');
                          if (!clip) return;
                          const relFrame = Math.max(0, playheadFrame - clip.timeline_start_frame);
                          const nextKf = [
                            ...clipKeyframes.filter((k) => Number(k.frame) !== relFrame),
                            { frame: relFrame, scale: scalePct / 100, x: posX, y: posY },
                          ].sort((a, b) => Number(a.frame) - Number(b.frame));
                          updateClip(project.id, clip.id, { keyframes: nextKf });
                          setToast(`已在第 ${relFrame} 帧写入关键帧（缩放 ${scalePct}%）`, 'success');
                        }}
                        className="rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--accent)] hover:border-[var(--accent)]"
                      >
                        + 打点({clipKeyframes.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const clip = requireSelectedClip('重置变换');
                          if (!clip) return;
                          updateClip(project.id, clip.id, {
                            transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
                          });
                          setToast('已重置当前片段位置、缩放与旋转参数', 'success');
                        }}
                        className="shrink-0 whitespace-nowrap text-[11px] text-[var(--muted)] hover:text-[var(--accent)]"
                      >
                        重置
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1">
                      <span className="text-[var(--muted)]">X</span>
                      <input
                        type="number"
                        value={posX}
                        onChange={(e) => {
                          const clip = requireSelectedClip('调整 X 坐标');
                          if (!clip) return;
                          updateClip(project.id, clip.id, {
                            transform: { ...clipTransform, x: Number(e.target.value) },
                          });
                        }}
                        className="timecode w-14 bg-transparent text-right text-[var(--text)] focus:outline-none"
                      />
                    </label>
                    <label className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1">
                      <span className="text-[var(--muted)]">Y</span>
                      <input
                        type="number"
                        value={posY}
                        onChange={(e) => {
                          const clip = requireSelectedClip('调整 Y 坐标');
                          if (!clip) return;
                          updateClip(project.id, clip.id, {
                            transform: { ...clipTransform, y: Number(e.target.value) },
                          });
                        }}
                        className="timecode w-14 bg-transparent text-right text-[var(--text)] focus:outline-none"
                      />
                    </label>
                  </div>
                  <div className="flex items-center justify-between gap-2.5">
                    <span className="w-10 shrink-0 text-[var(--muted)]">缩放</span>
                    <StudioSlider
                      value={scalePct}
                      min={10}
                      max={300}
                      step={1}
                      defaultValue={100}
                      ariaLabel="缩放"
                      className="flex-1"
                      onValueChange={(val) => {
                        const clip = requireSelectedClip('缩放画面');
                        if (!clip) return;
                        updateClip(project.id, clip.id, {
                          transform: { ...clipTransform, scale: val / 100 },
                        });
                      }}
                    />
                    <span className="timecode w-11 text-right">{scalePct}%</span>
                  </div>
                  <div className="flex items-center justify-between gap-2.5">
                    <span className="w-10 shrink-0 text-[var(--muted)]">旋转</span>
                    <StudioSlider
                      value={rotation}
                      min={-45}
                      max={45}
                      step={1}
                      defaultValue={0}
                      ariaLabel="旋转"
                      className="flex-1"
                      onValueChange={(val) => {
                        const clip = requireSelectedClip('旋转画面');
                        if (!clip) return;
                        updateClip(project.id, clip.id, {
                          transform: { ...clipTransform, rotation: val },
                        });
                      }}
                    />
                    <span className="timecode w-11 text-right">{rotation}°</span>
                  </div>
                  <div className="flex items-center justify-between gap-2.5">
                    <span className="w-10 shrink-0 text-[var(--muted)]">透明度</span>
                    <StudioSlider
                      value={clipOpacity}
                      min={10}
                      max={100}
                      step={1}
                      defaultValue={100}
                      ariaLabel="透明度"
                      className="flex-1"
                      onValueChange={(val) => {
                        const clip = requireSelectedClip('调整透明度');
                        if (!clip) return;
                        updateClip(project.id, clip.id, {
                          transform: { ...clipTransform, opacity: val / 100 },
                        });
                      }}
                    />
                    <span className="timecode w-11 text-right">{clipOpacity}%</span>
                  </div>

                  <div className="space-y-1.5 pt-1">
                    <span className="text-[11px] text-[var(--muted)]">入场转场（点击即时切换）</span>
                    <div className="grid grid-cols-3 gap-1">
                      {[
                        { value: 'none', label: '硬切', sw: 'from-[#18181b] via-[#18181b] to-[#52525b]' },
                        { value: 'dissolve', label: '交叉溶解', sw: 'from-[#18181b] via-[#6b7280] to-[#d4d4d8]' },
                        { value: 'fadeblack', label: '黑场淡变', sw: 'from-[#52525b] via-[#09090b] to-[#52525b]' },
                        { value: 'wipeleft', label: '左滑切换', sw: 'from-[#0e746d] via-[#14b8a6] to-[#18181b]' },
                        { value: 'smoothleft', label: '平滑推移', sw: 'from-[#334155] via-[#64748b] to-[#e2e8f0]' },
                      ].map((tr) => (
                        <button
                          key={tr.value}
                          type="button"
                          onClick={() => {
                            const clip = requireSelectedClip(`设置转场「${tr.label}」`);
                            if (!clip) return;
                            updateClip(project.id, clip.id, { transitions: tr.value === 'none' ? [] : [tr.value] });
                          }}
                          className={`rounded-lg border p-1.5 text-left transition-all ${
                            clipTransition === tr.value
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border)]'
                          }`}
                        >
                          <div className={`mb-1 h-1.5 w-full rounded-full bg-gradient-to-r ${tr.sw}`} />
                          <div className="truncate text-[10.5px] font-medium">{tr.label}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-[var(--muted)]">播放倍速</span>
                    <StudioSelect
                      value={String(clipSpeedVal)}
                      onValueChange={(v) => {
                        const clip = requireSelectedClip('切换播放倍速');
                        if (!clip) return;
                        const map: Record<string, { num: number; den: number }> = {
                          '0.5': { num: 1, den: 2 },
                          '0.75': { num: 3, den: 4 },
                          '1': { num: 1, den: 1 },
                          '1.5': { num: 3, den: 2 },
                          '2': { num: 2, den: 1 },
                        };
                        const sp = map[v] || { num: 1, den: 1 };
                        updateClip(project.id, clip.id, { speed: { ...sp, reverse: clipReverse } });
                      }}
                      className="min-w-[134px]"
                      options={[
                        { value: '0.5', label: '0.5× 慢动作' },
                        { value: '0.75', label: '0.75× 舒缓' },
                        { value: '1', label: '1.0× 原速' },
                        { value: '1.5', label: '1.5× 紧凑' },
                        { value: '2', label: '2.0× 快进' },
                      ]}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--muted)]">画面倒放</span>
                    <StudioSwitch
                      testId="manual-clip-reverse"
                      checked={clipReverse}
                      onCheckedChange={(checked) => {
                        const clip = requireSelectedClip('切换画面倒放');
                        if (!clip) return;
                        updateClip(project.id, clip.id, {
                          speed: { num: clip.speed?.num ?? 1, den: clip.speed?.den ?? 1, reverse: checked },
                        });
                      }}
                      ariaLabel="画面倒放"
                    />
                  </div>
                </div>

                {/* Group 2 (Default Expanded): Color Grading, 3D LUT & Color Space (Promoted in 'color' layout!) */}
                <div
                  className={`space-y-2.5 ${
                    layoutPreset === 'color'
                      ? 'order-first rounded-xl border border-[var(--accent)]/35 bg-[var(--bg)]/55 p-3'
                      : 'border-t border-[var(--border-subtle)] pt-3'
                  }`}
                >
                  <div className="flex items-center justify-between font-medium text-[var(--text)]">
                    <span>调色与色彩空间</span>
                    <span className="timecode text-[10.5px] text-[var(--muted)]">{activeColorSpace}</span>
                  </div>
                  {(
                    [
                      ['exposure', '曝光', -1, 1],
                      ['contrast', '对比度', -1, 1],
                      ['highlights', '高光', -1, 1],
                      ['shadows', '阴影', -1, 1],
                      ['saturation', '饱和度', -1, 1],
                    ] as const
                  ).map(([key, label, min, max]) => (
                    <div key={key} className="flex items-center justify-between gap-2.5">
                      <span className="w-11 shrink-0 text-[var(--muted)]">{label}</span>
                      <StudioSlider
                        value={color[key]}
                        min={min}
                        max={max}
                        step={0.05}
                        defaultValue={0}
                        ariaLabel={label}
                        className="flex-1"
                        onValueChange={(val) => scheduleColorConfigUpdate({ [key]: val })}
                        onValueCommit={(val) => scheduleColorConfigUpdate({ [key]: val }, true)}
                      />
                      <span className="timecode w-10 rounded bg-[var(--bg)] px-1 py-0.5 text-right text-[11px]">
                        {color[key].toFixed(2)}
                      </span>
                    </div>
                  ))}

                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11.5px] font-medium text-[var(--text)]">风格调色预设 (3D LUT)</span>
                      {(activeLut !== 'none' || Boolean(tl?.color_config?.lut_id || tl?.color_config?.lut_path)) && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveLut('none');
                            updateColorConfig(project.id, { lut_id: null, lut_name: null, lut_path: null });
                            setToast('已还原原色并清除当前 3D LUT', 'success');
                          }}
                          className="text-[10.5px] text-[var(--muted)] hover:text-[var(--accent)]"
                        >
                          还原原色
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          ['cinema_teal_orange', '电影青橙', 'from-[#0f766e] via-[#1e293b] to-[#ea580c]'],
                          ['cold_noir', '冷调悬疑', 'from-[#0f172a] via-[#1d4ed8] to-[#94a3b8]'],
                          ['warm_film', '暖调胶片', 'from-[#4A2518] via-[#9A3412] to-[#FDBA74]'],
                        ] as const
                      ).map(([pidLut, lbl, grad]) => (
                        <button
                          key={pidLut}
                          type="button"
                          onClick={async () => {
                            setActiveLut(pidLut);
                            if (!backendOnline) {
                              setToast(`已实时预览 ${lbl} 胶片色调`, 'info');
                              return;
                            }
                            try {
                              const existingLut = projectLuts.find(
                                (item) => String(item.preset || '') === pidLut || String(item.name || '') === lbl,
                              );
                              if (existingLut && typeof existingLut.id === 'string') {
                                updateColorConfig(project.id, {
                                  lut_id: existingLut.id,
                                  lut_name: String(existingLut.name || lbl),
                                  lut_path: typeof existingLut.path === 'string' ? existingLut.path : null,
                                  lut_preset: pidLut,
                                });
                                setToast(`已复用并切换 ${lbl} 3D LUT（渲染成片时同步生效）`, 'success');
                              } else {
                                const created = await narralumeApi.createProjectLut(project.id, lbl, pidLut);
                                if (created?.lut) {
                                  setProjectLuts((prev) => [
                                    created.lut,
                                    ...prev.filter((x) => String(x.preset || x.id) !== pidLut && String(x.id) !== String(created.lut.id)),
                                  ]);
                                }
                                await selectProject(project.id);
                                setToast(`已实时预览并挂载 ${lbl} 3D LUT（渲染成片时同步生效）`, 'success');
                              }
                            } catch (err) {
                              setToast(`挂载 3D LUT 失败：${formatApiError(err)}`, 'error');
                            }
                          }}
                          className={`rounded-lg border p-1.5 text-left transition-all ${
                            activeLut === pidLut
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)]'
                          }`}
                        >
                          <div className={`mb-1 h-3 w-full rounded bg-gradient-to-r ${grad}`} />
                          <div className="truncate text-[10.5px] font-medium">{lbl}</div>
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10.5px] text-[var(--muted-dim)]">色彩空间:</span>
                      {(['Rec.709', 'Rec.2020', 'Display-P3'] as const).map((cs) => (
                        <button
                          key={cs}
                          type="button"
                          onClick={async () => {
                            setActiveColorSpace(cs);
                            if (backendOnline) {
                              try {
                                await narralumeApi.updateColorSpace(project.id, cs);
                                await selectProject(project.id);
                              } catch (err) {
                                setToast(`切换色彩空间失败：${formatApiError(err)}`, 'error');
                                return;
                              }
                            }
                            setToast(`已切换色彩空间输出：${cs}`, 'success');
                          }}
                          className={`rounded-md border px-2 py-0.5 text-[10.5px] ${
                            activeColorSpace === cs
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)]'
                          }`}
                        >
                          {cs}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Group 3 (Progressive Disclosure <details>): In/Out Frames, Keyframes & FX Switches */}
                <details className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 px-2.5 py-2">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--text)] [&::-webkit-details-marker]:hidden">
                    <span className="truncate">
                      入出点帧 · 关键帧 ({clipKeyframes.length}) · 特效开关 ({clipEffects.length})
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)] transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="mt-2.5 space-y-2.5 border-t border-[var(--border-subtle)] pt-2.5">
                    {selectedClip && (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-1">
                          <span className="text-[11px] text-[var(--muted)]">入点帧</span>
                          <input
                            type="number"
                            min={0}
                            value={selectedClip.source_pts}
                            onChange={(e) =>
                              updateClip(project.id, selectedClip.id, { source_pts: Math.max(0, Number(e.target.value)) })
                            }
                            className="timecode w-12 bg-transparent text-right text-[var(--text)] focus:outline-none"
                          />
                        </label>
                        <label className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-1">
                          <span className="text-[11px] text-[var(--muted)]">时长帧</span>
                          <input
                            type="number"
                            min={12}
                            value={selectedClip.timeline_duration_frames}
                            onChange={(e) =>
                              updateClip(project.id, selectedClip.id, { timeline_duration_frames: Math.max(12, Number(e.target.value)) })
                            }
                            className="timecode w-12 bg-transparent text-right text-[var(--text)] focus:outline-none"
                          />
                        </label>
                      </div>
                    )}
                    {clipKeyframes.length > 0 && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                          <span>已打点关键帧</span>
                          <button
                            type="button"
                            onClick={() => {
                              if (!selectedClip) return;
                              updateClip(project.id, selectedClip.id, { keyframes: [] });
                              setToast('已清空当前片段关键帧', 'info');
                            }}
                            className="text-[10.5px] hover:text-[var(--error)]"
                          >
                            清空
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {clipKeyframes.map((kf, idx) => (
                            <button
                              key={`${String(kf.frame)}-${idx}`}
                              type="button"
                              onClick={() => {
                                if (!selectedClip) return;
                                setPlayheadFrame(selectedClip.timeline_start_frame + Number(kf.frame || 0));
                              }}
                              className="timecode rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--text)] hover:border-[var(--accent)]"
                            >
                              F{String(kf.frame ?? 0)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="space-y-1">
                      <span className="text-[11px] text-[var(--muted)]">画面特效开关</span>
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          [
                            ['vignette', '暗角'],
                            ['film_grain', '胶片颗粒'],
                            ['optical_flare', '柔光'],
                            ['sharpen', '锐化'],
                            ['bw', '黑白'],
                            ['denoise', '画质去噪'],
                            ['stabilize', '画面防抖'],
                          ] as const
                        ).map(([fx, label]) => {
                          const active = clipEffects.includes(fx);
                          return (
                            <button
                              key={fx}
                              type="button"
                              onClick={() => {
                                const clip = requireSelectedClip(`切换特效「${label}」`);
                                if (!clip) return;
                                const next = active ? clipEffects.filter((x) => x !== fx) : [...clipEffects, fx];
                                updateClip(project.id, clip.id, { effects: next });
                              }}
                              className={`rounded-md border px-2 py-0.5 text-[11px] ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)]'
                              }`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </details>

                {/* Group 4 (Progressive Disclosure <details>): Nested Compound Clips & Font Bundle */}
                <details className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 px-2.5 py-2">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--text)] [&::-webkit-details-marker]:hidden">
                    <span>嵌套复合片段与字体包</span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)] transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                    <button
                      type="button"
                      data-testid="manual-compound-clip-btn"
                      onClick={async () => {
                        if (!backendOnline) {
                          setToast('启动主控端后可将选中镜头合并为嵌套复合序列', 'warning');
                          return;
                        }
                        const v1 = safeTracks.find((t) => t.id === 'V1');
                        const selectedOwnerTrack = selectedClip
                          ? safeTracks.find((t) => t.clips.some((c) => c.id === selectedClip.id))
                          : undefined;
                        const ids = selectedClip
                          ? (() => {
                              const laneClips = selectedOwnerTrack?.clips || [];
                              const idx = laneClips.findIndex((c) => c.id === selectedClip.id);
                              if (idx >= 0 && laneClips[idx + 1]) {
                                return [selectedClip.id, laneClips[idx + 1].id];
                              }
                              return [selectedClip.id];
                            })()
                          : (v1?.clips || []).slice(0, 2).map((c) => c.id);
                        if (ids.length === 0) {
                          setToast('请先在时间线选中片段后再创建嵌套复合序列', 'warning');
                          return;
                        }
                        try {
                          await narralumeApi.createCompoundClip(
                            project.id,
                            selectedClip ? `复合片段 · ${selectedClip.label.slice(0, 14)}` : '主线复合序列',
                            ids,
                          );
                          await selectProject(project.id);
                          setToast(`已将选中的 ${ids.length} 段片段合并为非破坏嵌套复合序列，导出时自动展开渲染`, 'success');
                        } catch (err) {
                          setToast(`创建复合序列失败：${formatApiError(err)}`, 'error');
                        }
                      }}
                      className="rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]"
                    >
                      创建嵌套复合片段
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!backendOnline) {
                          setToast('主控服务未连接，请先启动主控服务后再打包字体排版包', 'warning');
                          return;
                        }
                        try {
                          const fb = await narralumeApi.exportFontBundle(project.id);
                          if (fb.download_url) {
                            const a = document.createElement('a');
                            a.href = fb.download_url;
                            a.download = `${project.id}_fonts_bundle.zip`;
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                          }
                          setToast(`已打包并开始下载字体与字幕排版包 (${Math.max(1, Math.round(fb.bytes / 1024))} KB)`, 'success');
                        } catch (err) {
                          setToast(`打包字体排版包失败：${formatApiError(err)}`, 'error');
                        }
                      }}
                      className="rounded-md border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1 text-[11px] hover:border-[var(--accent)]"
                    >
                      打包字体排版包
                    </button>
                  </div>
                </details>

                {/* Group 5 (Progressive Disclosure <details>): Project Shooting StyleBible (testid preserved in DOM!) */}
                <details
                  data-testid="manual-style-bible-card"
                  className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/80 px-2.5 py-2"
                >
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--text)] [&::-webkit-details-marker]:hidden">
                    <span className="inline-flex items-center gap-1.5">
                      <Palette className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>项目视觉风格圣经</span>
                      {styleVisualTone.trim() && (
                        <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--accent)]">
                          已配置
                        </span>
                      )}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)] transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="mt-2.5 space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] text-[var(--muted)]">项目级影调与布光规范</span>
                      <button
                        type="button"
                        data-testid="manual-save-style-bible-btn"
                        disabled={styleBibleSaving}
                        title={styleBibleSaving ? '正在保存项目风格圣经，请稍候…' : '保存影调、布光与镜头语言规范到当前工程'}
                        onClick={() => void handleSaveStyleBible()}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--on-accent)] hover:opacity-90 disabled:opacity-45"
                      >
                        <Check className="h-3 w-3" />
                        <span>{styleBibleSaving ? '保存中…' : '保存圣经'}</span>
                      </button>
                    </div>
                    <input
                      type="text"
                      data-testid="style-bible-tone-input"
                      value={styleVisualTone}
                      onChange={(e) => setStyleVisualTone(e.target.value)}
                      placeholder="视觉影调（如：低饱和冷青电影胶片感）"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)]"
                    />
                    <input
                      type="text"
                      data-testid="style-bible-lighting-input"
                      value={styleLightingRules}
                      onChange={(e) => setStyleLightingRules(e.target.value)}
                      placeholder="布光规则（如：自然逆光轮廓 + 柔和漫反射补光）"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)]"
                    />
                    <input
                      type="text"
                      data-testid="style-bible-lens-input"
                      value={styleLensLanguage}
                      onChange={(e) => setStyleLensLanguage(e.target.value)}
                      placeholder="镜头语言（如：35mm 手持跟拍 + 85mm 浅景深特写）"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)]"
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={styleColorPalette}
                        onChange={(e) => setStyleColorPalette(e.target.value)}
                        placeholder="主色调色板（逗号分隔）"
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)]"
                      />
                      <input
                        type="text"
                        value={styleForbiddenElements}
                        onChange={(e) => setStyleForbiddenElements(e.target.value)}
                        placeholder="禁用画面元素（逗号分隔）"
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)]"
                      />
                    </div>
                    {styleColorPalette.trim() && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {styleColorPalette
                          .split(/[,，、]/)
                          .map((s) => s.trim())
                          .filter(Boolean)
                          .slice(0, 6)
                          .map((tok, idx) => {
                            const isHex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(tok);
                            return (
                              <span
                                key={`${tok}-${idx}`}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[10px] text-[var(--muted)]"
                              >
                                {isHex && <span className="h-2.5 w-2.5 rounded-full border border-white/20" style={{ backgroundColor: tok }} />}
                                <span>{tok}</span>
                              </span>
                            );
                          })}
                      </div>
                    )}
                  </div>
                </details>

                <div className="border-t border-[var(--border-subtle)] pt-3">
                  <WorkstationAgentStrip
                    compact
                    station="manual_video"
                    projectId={project.id}
                    agents={[
                      { role: 'nle_editing_director', label: '剪辑节奏导演', actionLabel: '剪辑节奏建议', hint: '分析当前时间线剪辑点、转场与倍速节奏' },
                      { role: 'art_director', label: '美术与影调指导', actionLabel: '影调/风格圣经', hint: '结合当前作品提炼影调色彩圣经与布光建议，支持一键填入风格圣经' },
                    ]}
                    buildPrompt={(role) =>
                      `工程：《${project.title}》（${String(project.settings.aspect || '16:9')} · 当前选中片段：${selectedClip?.label || '未选'}）\n现有调色：曝光 ${color.exposure}、对比 ${color.contrast}、饱和 ${color.saturation}、LUT ${activeLut}、色彩空间 ${activeColorSpace}\n现有风格圣经：影调「${styleVisualTone || '未设'}」，布光「${styleLightingRules || '未设'}」，镜头语言「${styleLensLanguage || '未设'}」\n请以【${role}】身份给出可立即执行的精剪转场或色彩影调建议。`
                    }
                    buildContext={() => ({
                      layout_preset: layoutPreset,
                      active_lut: activeLut,
                      color_space: activeColorSpace,
                      selected_clip_id: selectedClip?.id,
                    })}
                    onApplyResult={(role, data) => {
                      const sd = data.structured_data || {};
                      if (role === 'art_director') {
                        const tone = String(sd.style_summary || sd.visual_tone || data.summary || '').trim();
                        const lighting = String(sd.lighting_rules || data.suggestions[0] || '').trim();
                        const lens = String(sd.lens_language || data.suggestions[1] || '').trim();
                        const pal = Array.isArray(sd.color_palette)
                          ? (sd.color_palette as unknown[]).map((x) => String(x || '').trim()).filter(Boolean).join(', ')
                          : '';
                        if (tone) setStyleVisualTone(tone.slice(0, 120));
                        if (lighting) setStyleLightingRules(lighting.slice(0, 120));
                        if (lens) setStyleLensLanguage(lens.slice(0, 120));
                        if (pal) setStyleColorPalette(pal);
                      } else if (role === 'nle_editing_director') {
                        const note = (data.suggestions[0] || data.summary || '剪辑节奏建议').slice(0, 36);
                        addTimelineMarker(project.id, playheadFrame, `AI剪辑:${note}`);
                        if (selectedClip && /溶解|dissolve/i.test(`${data.summary} ${data.suggestions.join(' ')}`)) {
                          updateClip(project.id, selectedClip.id, { transitions: ['dissolve'] });
                        }
                      }
                    }}
                    applyLabel="一键采纳到面板"
                  />
                </div>
              </div>
            ) : inspectorTab === 'audio' ? (
              <div className="space-y-3 text-[12px]">
                {!activeAudioClip && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-2.5 py-1.5 text-[11px] text-[var(--muted)]">
                    尚未选中音频片段（单段音量与淡入淡出已禁用，请先导入或展开下方 AI 音频生成；全局混音策略可直接配置）
                  </div>
                )}
                <div
                  title={!activeAudioClip ? '当前时间线暂无音频片段，请先导入或生成配音/配乐后调节单段音量' : '调整当前音频片段增益'}
                  className={`flex items-center justify-between gap-2.5 ${!activeAudioClip ? 'opacity-45' : ''}`}
                >
                  <span className="w-11 shrink-0 text-[var(--muted)]">音量</span>
                  <StudioSlider
                    value={audioGain}
                    min={0}
                    max={150}
                    step={1}
                    defaultValue={100}
                    disabled={!activeAudioClip}
                    ariaLabel="音量"
                    className="flex-1"
                    onValueChange={(val) =>
                      activeAudioClip && updateClip(project.id, activeAudioClip.id, { gain: val / 100 })
                    }
                  />
                  <span className="timecode w-10 text-right">{audioGain}%</span>
                </div>
                <div
                  title={!activeAudioClip ? '当前时间线暂无音频片段，请先导入或生成配音/配乐后调节淡入时长' : '调整音频淡入时长'}
                  className={`flex items-center justify-between gap-2.5 ${!activeAudioClip ? 'opacity-45' : ''}`}
                >
                  <span className="w-11 shrink-0 text-[var(--muted)]">淡入</span>
                  <StudioSlider
                    value={fadeInSec}
                    min={0}
                    max={3}
                    step={0.1}
                    defaultValue={0.3}
                    disabled={!activeAudioClip}
                    ariaLabel="淡入"
                    className="flex-1"
                    onValueChange={(val) =>
                      activeAudioClip && updateClip(project.id, activeAudioClip.id, { fade_in_s: val })
                    }
                  />
                  <span className="timecode w-10 text-right">{fadeInSec.toFixed(1)}s</span>
                </div>
                <div
                  title={!activeAudioClip ? '当前时间线暂无音频片段，请先导入或生成配音/配乐后调节淡出时长' : '调整音频淡出时长'}
                  className={`flex items-center justify-between gap-2.5 ${!activeAudioClip ? 'opacity-45' : ''}`}
                >
                  <span className="w-11 shrink-0 text-[var(--muted)]">淡出</span>
                  <StudioSlider
                    value={fadeOutSec}
                    min={0}
                    max={3}
                    step={0.1}
                    defaultValue={0.4}
                    disabled={!activeAudioClip}
                    ariaLabel="淡出"
                    className="flex-1"
                    onValueChange={(val) =>
                      activeAudioClip && updateClip(project.id, activeAudioClip.id, { fade_out_s: val })
                    }
                  />
                  <span className="timecode w-10 text-right">{fadeOutSec.toFixed(1)}s</span>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5">
                  <span className="text-[var(--muted)]">目标响度</span>
                  <StudioSelect
                    value={loudnessTarget}
                    onValueChange={(v) => updateAudioConfig(project.id, { loudness_lufs: Number(v) })}
                    className="min-w-[134px]"
                    options={[
                      { value: '-14', label: '-14 LUFS 流媒体' },
                      { value: '-16', label: '-16 LUFS 短剧' },
                      { value: '-23', label: '-23 LUFS 广电' },
                    ]}
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[var(--muted)]">对白触发配乐自动闪避</span>
                  <StudioSwitch
                    testId="manual-sidechain-ducking-switch"
                    checked={sidechainDucking}
                    onCheckedChange={(v) => updateAudioConfig(project.id, { sidechain_ducking: v })}
                    ariaLabel="对白触发配乐自动闪避"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">广播级人声清晰度均衡</span>
                  <StudioSwitch
                    testId="manual-dialogue-eq-switch"
                    checked={dialogueEq}
                    onCheckedChange={(v) => updateAudioConfig(project.id, { dialogue_eq: v })}
                    ariaLabel="广播级人声清晰度均衡"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">智能语音降噪</span>
                  <StudioSwitch checked={denoiseEnabled} onCheckedChange={setDenoiseEnabled} ariaLabel="智能语音降噪" />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">人声与伴奏分轨</span>
                  <StudioSwitch checked={stemSplitEnabled} onCheckedChange={setStemSplitEnabled} ariaLabel="人声与伴奏分轨" />
                </div>

                {/* Progressive Disclosure <details>: AI Voice / Music / SFX Generation Form */}
                <details className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 px-2.5 py-2">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--text)] [&::-webkit-details-marker]:hidden">
                    <span className="truncate">AI 生成配音 / 配乐 / 音效</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9.5px] ${
                          liveAvailability.audio_studio?.ready
                            ? 'bg-[var(--success)]/15 text-[var(--success)]'
                            : 'bg-[var(--warning)]/15 text-[var(--warning)]'
                        }`}
                      >
                        {liveAvailability.audio_studio?.label || '音频待机'}
                      </span>
                      <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)] transition-transform group-open:rotate-180" />
                    </div>
                  </summary>
                  <div className="mt-2.5 space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        value={audioLang}
                        onChange={(e) => setAudioLang(e.target.value)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--text)]"
                      >
                        <option value="zh-CN">普通话配音</option>
                        <option value="en-US">美式英语</option>
                        <option value="ja-JP">日语配音</option>
                        <option value="es-ES">西班牙语</option>
                      </select>
                      <select
                        value={audioEmotion}
                        onChange={(e) => setAudioEmotion(e.target.value)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--text)]"
                      >
                        <option value="warm">温暖叙事</option>
                        <option value="tense">低沉悬疑</option>
                        <option value="excited">热情紧凑</option>
                        <option value="calm">冷静纪录片</option>
                      </select>
                    </div>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-[var(--muted)]">角色台词（留空默认取当前字幕）</span>
                      <input
                        type="text"
                        value={audioDialogueText}
                        onChange={(e) => setAudioDialogueText(e.target.value)}
                        placeholder={activeSubtitle?.text || '输入需要生成的角色对白…'}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--text)]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-[var(--muted)]">原创配乐描述</span>
                      <input
                        type="text"
                        value={audioMusicPrompt}
                        onChange={(e) => setAudioMusicPrompt(e.target.value)}
                        placeholder="输入原创场景配乐的乐器、节奏与情绪…"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--text)]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-[var(--muted)]">画面同步音效描述 (SFX)</span>
                      <input
                        type="text"
                        value={audioSfxPrompt}
                        onChange={(e) => setAudioSfxPrompt(e.target.value)}
                        placeholder="输入环境声、脚步、风声等同步音效描述…"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--text)]"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const sample = audioDialogueText.trim() || activeSubtitle?.text || '叙光智能配音情绪试听效果';
                          if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
                            window.speechSynthesis.cancel();
                            const u = new SpeechSynthesisUtterance(sample);
                            u.lang = audioLang;
                            u.rate = audioEmotion === 'excited' ? 1.15 : audioEmotion === 'tense' ? 0.92 : 1.0;
                            window.speechSynthesis.speak(u);
                            setToast(`正在试听（${audioLang} · ${audioEmotion}）`);
                          } else {
                            setToast('当前浏览器未启用语音试听');
                          }
                        }}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-2 py-1.5 text-center text-[11px] font-medium hover:border-[var(--accent)]"
                      >
                        ▶ 即时试听
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDispatchAudioJob('audio.tts', '多语种情绪配音')}
                        className="btn-iris rounded-lg px-2 py-1.5 text-center text-[11px] font-medium"
                      >
                        生成角色配音
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDispatchAudioJob('audio.lip', '人物口型同步')}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-center text-[11px] hover:border-[var(--accent)]"
                      >
                        人物口型同步
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDispatchAudioJob('asr.transcribe', '语音自动转字幕')}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-center text-[11px] hover:border-[var(--accent)]"
                      >
                        语音转字幕
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDispatchAudioJob('audio.music', '商业级配乐生成')}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-center text-[11px] hover:border-[var(--accent)]"
                      >
                        原创场景配乐
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDispatchAudioJob('audio.sfx', '视频同步氛围音效')}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-center text-[11px] hover:border-[var(--accent)]"
                      >
                        画面同步音效
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDispatchAudioJob('audio.mix', '人声伴奏分离与深度降噪')}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-raised)] py-1.5 text-center text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      应用降噪 / 人声伴奏分离
                    </button>
                  </div>
                </details>

                <div className="border-t border-[var(--border-subtle)] pt-2.5">
                  <WorkstationAgentStrip
                    compact
                    station="manual_audio"
                    projectId={project.id}
                    agents={[
                      { role: 'voice_casting_director', label: '配音选角导演', actionLabel: '配音情感建议', hint: '匹配角色声线、语速与情绪台词提示，支持一键填入配音台词' },
                      { role: 'music_sfx_supervisor', label: '配乐音效指导', actionLabel: '配乐/音效提示词', hint: '设计场景配乐乐器与画面同步音效，支持一键填入配乐/SFX 描述' },
                    ]}
                    buildPrompt={(role) =>
                      `工程：《${project.title}》，当前镜头：${activeVideoClip?.label || '主序列'}，当前字幕：${activeSubtitle?.text || '暂无'}\n语种：${audioLang}，情绪：${audioEmotion}，目标响度：${loudnessTarget} LUFS\n现有配乐描述：${audioMusicPrompt}\n现有音效描述：${audioSfxPrompt}\n请以【${role}】身份给出可直接填入生成的配音/配乐/音效方案。`
                    }
                    buildContext={() => ({
                      language: audioLang,
                      emotion: audioEmotion,
                      loudness_lufs: Number(loudnessTarget),
                      active_subtitle: activeSubtitle?.text || '',
                    })}
                    onApplyResult={(role, data) => {
                      const sd = data.structured_data || {};
                      if (role === 'voice_casting_director') {
                        const assigns = Array.isArray(sd.voice_assignments) ? (sd.voice_assignments as Array<Record<string, unknown>>) : [];
                        const firstLine =
                          (typeof assigns[0]?.line === 'string' && assigns[0].line.trim()) ||
                          (typeof assigns[0]?.sample_line === 'string' && assigns[0].sample_line.trim()) ||
                          data.suggestions[0] ||
                          data.summary;
                        if (firstLine) setAudioDialogueText(String(firstLine).slice(0, 140));
                      } else if (role === 'music_sfx_supervisor') {
                        const bgms = Array.isArray(sd.bgm_cues) ? (sd.bgm_cues as Array<Record<string, unknown> | string>) : [];
                        const sfxs = Array.isArray(sd.sfx_cues) ? (sd.sfx_cues as Array<Record<string, unknown> | string>) : [];
                        const bgmTxt =
                          bgms[0]
                            ? typeof bgms[0] === 'string'
                              ? bgms[0]
                              : String(bgms[0].prompt || bgms[0].description || bgms[0].style || '')
                            : data.suggestions[0] || '';
                        const sfxTxt =
                          sfxs[0]
                            ? typeof sfxs[0] === 'string'
                              ? sfxs[0]
                              : String(sfxs[0].prompt || sfxs[0].description || sfxs[0].sound || '')
                            : data.suggestions[1] || '';
                        if (bgmTxt) setAudioMusicPrompt(bgmTxt.slice(0, 120));
                        if (sfxTxt) setAudioSfxPrompt(sfxTxt.slice(0, 120));
                      }
                    }}
                    applyLabel="一键填入音画参数"
                  />
                </div>
              </div>
            ) : inspectorTab === 'subtitle' ? (
              <div className="space-y-3 text-[12px]">
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5">
                  <div className="flex items-center justify-between gap-2.5">
                    <span className="shrink-0 text-[var(--muted)]">字号</span>
                    <StudioSlider
                      value={subtitleFontSize}
                      min={12}
                      max={28}
                      step={1}
                      defaultValue={15}
                      ariaLabel="字幕字号"
                      className="flex-1"
                      onValueChange={(val) => handleSubtitleFontSizeChange(val)}
                    />
                    <span className="timecode w-9 text-right">{subtitleFontSize}px</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--muted)]">显示字幕安全区</span>
                    <StudioSwitch
                      testId="manual-safe-area-switch"
                      checked={showSafeArea}
                      onCheckedChange={setShowSafeArea}
                      ariaLabel="显示字幕安全区"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="font-medium text-[var(--text)]">T1 字幕轨文案（实时预览）</span>
                  <button
                    type="button"
                    onClick={() => {
                      const curTl = project.timeline_data;
                      if (!curTl) {
                        appendClipToTrack(project.id, 'T1', {
                          asset_id: `sub-${Date.now()}`,
                          label: '新字幕对白内容',
                          text: '新字幕对白内容',
                          duration_frames: 120,
                        });
                        return;
                      }
                      const mltSize = Math.round(subtitleFontSize * 2.8);
                      const nextTracks = (curTl.tracks ?? []).map((t) => {
                        if (t.id !== 'T1' || t.locked) return t;
                        const tail = t.clips.reduce(
                          (mx, c) => Math.max(mx, c.timeline_start_frame + c.timeline_duration_frames),
                          0,
                        );
                        return {
                          ...t,
                          font_size: mltSize,
                          ui_font_size: subtitleFontSize,
                          clips: [
                            ...t.clips,
                            {
                              id: `clip-T1-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                              asset_id: `sub-${Date.now()}`,
                              label: '新字幕对白内容',
                              text: '新字幕对白内容',
                              font_size: mltSize,
                              ui_font_size: subtitleFontSize,
                              timeline_start_frame: tail,
                              timeline_duration_frames: 120,
                              source_pts: 0,
                              effects: [],
                              transitions: [],
                              keyframes: [],
                            },
                          ],
                        } as TimelineTrack;
                      });
                      useStudioStore.setState((s) => ({
                        timelineUndoStack: [...s.timelineUndoStack.slice(-24), curTl],
                        timelineRedoStack: [],
                        projects: s.projects.map((p) =>
                          p.id === project.id && p.timeline_data
                            ? { ...p, timeline_data: { ...p.timeline_data, tracks: nextTracks } }
                            : p,
                        ),
                      }));
                      setToast('已新增字幕并同步当前字号设置');
                      if (backendOnline && isBackendProjectId(project.id)) {
                        void narralumeApi
                          .applyTimelineCommand(project.id, 'replace_tracks', { tracks: nextTracks }, project.current_revision)
                          .then((res) => {
                            useStudioStore.setState((s) => ({
                              projects: s.projects.map((p) =>
                                p.id === project.id
                                  ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline }
                                  : p,
                              ),
                            }));
                          })
                          .catch((err) => setToast(`同步新增字幕失败：${formatApiError(err)}`));
                      }
                    }}
                    className="flex items-center gap-1 text-[11.5px] text-[var(--accent)] hover:underline"
                  >
                    <Plus className="h-3 w-3" />
                    <span>新增字幕</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {(subtitleTrack?.clips ?? []).map((sub) => (
                    <div key={sub.id} className="space-y-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-2.5">
                      <button
                        type="button"
                        onClick={() => setPlayheadFrame(sub.timeline_start_frame + 6)}
                        className="timecode text-[10.5px] text-[var(--accent)] hover:underline"
                      >
                        {formatTimecode(sub.timeline_start_frame)}（点击定位预览）
                      </button>
                      <textarea
                        rows={2}
                        data-testid={`subtitle-edit-${sub.id}`}
                        value={sub.text ?? sub.label}
                        onChange={(e) => updateSubtitleClip(project.id, sub.id, e.target.value)}
                        className="w-full resize-none bg-transparent text-[12px] text-[var(--text)] focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setExportDefaultFormat('srt');
                    setExportOpen(true);
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] py-2 text-[12px] hover:border-[var(--accent)]"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>导出双语 .srt 字幕</span>
                </button>

                <div className="border-t border-[var(--border-subtle)] pt-2.5">
                  <WorkstationAgentStrip
                    compact
                    station="manual_subtitle"
                    projectId={project.id}
                    agents={[
                      {
                        role: 'subtitle_localization_editor',
                        label: '字幕断行与双语校对',
                        actionLabel: 'AI 字幕断行/校对',
                        hint: '按阅读语速优化字幕断行、错别字与双语地道表达，支持一键写回 T1 字幕轨',
                      },
                    ]}
                    buildPrompt={() => {
                      const subLines = (subtitleTrack?.clips ?? [])
                        .map((c, idx) => `${idx + 1}. [${formatTimecode(c.timeline_start_frame, tlFpsInt)}] ${c.text ?? c.label}`)
                        .join('\n');
                      return `工程：《${project.title}》，画幅 ${String(project.settings.aspect || '16:9')}，当前字幕字号 ${subtitleFontSize}px。\n当前 T1 字幕轨内容：\n${subLines || '当前暂无字幕条目，请根据项目创意生成 2 条精炼开场字幕'}\n请优化断行节奏与精炼字幕文案。`;
                    }}
                    buildContext={() => ({
                      subtitle_count: (subtitleTrack?.clips ?? []).length,
                      font_size: subtitleFontSize,
                      aspect: project.settings.aspect || '16:9',
                    })}
                    onApplyResult={(_role, data) => {
                      const sd = data.structured_data || {};
                      const cues = Array.isArray(sd.cues) ? (sd.cues as Array<Record<string, unknown> | string>) : [];
                      const existingClips = subtitleTrack?.clips ?? [];
                      const cueTexts = cues
                        .map((item) => (typeof item === 'string' ? item.trim() : String(item.text || item.line || item.subtitle || '').trim()))
                        .filter(Boolean);
                      const linesToApply =
                        cueTexts.length > 0
                          ? cueTexts
                          : (data.suggestions || []).map((s) => s.replace(/^[\d.\-、\s]+/, '').trim()).filter(Boolean);
                      if (linesToApply.length === 0) return;
                      if (existingClips.length > 0) {
                        linesToApply.slice(0, existingClips.length).forEach((txt, idx) => {
                          updateSubtitleClip(project.id, existingClips[idx].id, txt);
                        });
                      } else {
                        appendClipToTrack(project.id, 'T1', {
                          asset_id: `sub-${Date.now()}`,
                          label: linesToApply[0],
                          text: linesToApply[0],
                          duration_frames: 120,
                        });
                      }
                    }}
                    applyLabel="一键更新字幕轨"
                  />
                </div>
              </div>
            ) : (
              <BrandMotionPanel
                projectId={project.id}
                playheadFrame={playheadFrame}
                onOverlayMounted={() => {
                  selectProject(project.id);
                }}
              />
            )}
          </aside>
        </div>

        {/* Slide-Over Reinforce Editing & Previs Panel (keeps bottom multi-track timeline live & visible!) */}
        {reinforceTool && (
          <div
            data-testid="manual-reinforce-drawer"
            className="fixed inset-x-3 bottom-3 top-[56px] z-40 flex flex-col lg:absolute lg:inset-y-0 lg:left-auto lg:right-0 lg:top-0 lg:bottom-0 lg:z-30 lg:w-[min(580px,calc(100vw-48px))]"
          >
            <ReinforceEditingPanels
              project={project}
              libraryAssets={uploadedAssets}
              initialSection={reinforceTool}
              activeSection={reinforceTool}
              onSectionChange={openReinforceTool}
              onTimelineUpdated={handleReinforceTimelineUpdated}
              onProjectRefresh={handleReinforceProjectRefresh}
              onClose={closeReinforceTool}
            />
          </div>
        )}
        </div>

        {/* Hairline Draggable Workspace Splitter (Edge-to-Edge) */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="上下拖动调整监看画布与时间线比例"
          data-testid="manual-timeline-splitter"
          onMouseDown={startTimelineSplitterDrag}
          className="group hidden h-[6px] shrink-0 cursor-row-resize items-center justify-center border-y border-[var(--border-subtle)] bg-[var(--bg)] lg:flex"
        >
          <span className="h-[2px] w-12 rounded-full bg-[var(--border)] transition-colors group-hover:bg-[var(--accent)]" />
        </div>

        {/* Bottom Half: Full-Width Edge-to-Edge Multi-Track NLE Timeline powered by @openreel/core & wavesurfer.js */}
        <section
          style={{ height: `${timelineHeightPx}px` }}
          className="studio-pane flex shrink-0 flex-col overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-1 text-[11.5px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" title="撤销 (Ctrl+Z)" onClick={() => undoTimeline(project.id)} className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                <Undo2 className="h-3.5 w-3.5" />
                <span>撤销</span>
              </button>
              <button type="button" title="重做 (Ctrl+Shift+Z)" onClick={() => redoTimeline(project.id)} className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                <Redo2 className="h-3.5 w-3.5" />
                <span>重做</span>
              </button>
              <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                data-testid="manual-split-btn"
                title="在播放头位置分割片段 (C) — 需先将播放头拖至片段内部"
                onClick={handleSplitAtPlayhead}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <Scissors className="h-3.5 w-3.5" />
                <span>分割</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const clip = requireSelectedClip('删除片段');
                  if (!clip) return;
                  deleteClip(project.id, clip.id, false);
                }}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const clip = requireSelectedClip('波纹删除');
                  if (!clip) return;
                  deleteClip(project.id, clip.id, true);
                }}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <Sliders className="h-3.5 w-3.5" />
                <span>波纹删除</span>
              </button>
              <button
                type="button"
                data-testid="manual-remove-gaps-btn"
                title="自动收拢当前轨道空白间隙（Ctrl+Z 可撤销）"
                onClick={() => void handleRemoveTrackGaps()}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <ChevronsLeft className="h-3.5 w-3.5" />
                <span>一键去间隙</span>
              </button>
              <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => setSnapOn(!snapOn)}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1 ${
                  snapOn ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/60' : 'text-[var(--muted)]'
                }`}
              >
                <Magnet className="h-3.5 w-3.5" />
                <span>吸附</span>
              </button>
              <button
                type="button"
                data-testid="manual-add-marker-btn"
                onClick={() => {
                  const lbl = `M${timelineMarkers.length + 1}@${formatTimecode(playheadFrame)}`;
                  addTimelineMarker(project.id, playheadFrame, lbl);
                  setToast(`已在 ${formatTimecode(playheadFrame)} 添加并持久化时间线标记`);
                }}
                className="flex items-center gap-1 rounded-lg px-2 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                title="在当前播放头添加时间线标记"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>标记({timelineMarkers.length})</span>
              </button>
              <button
                type="button"
                data-testid="manual-proxy-toggle-btn"
                onClick={async () => {
                  const next = !useProxyMode;
                  setUseProxyMode(next);
                  try {
                    window.localStorage.setItem(`narralume_nle_proxy_${project.id}`, next ? '1' : '0');
                  } catch {
                    // ignore
                  }
                  if (next && backendOnline && activeVideoClip?.asset_id && uploadedAssets.some((a) => a.id === activeVideoClip.asset_id)) {
                    try {
                      await narralumeApi.createAssetProxy(activeVideoClip.asset_id);
                      setToast('已生成 720p 流畅编辑代理（导出时自动重链接高清母版）', 'success');
                      return;
                    } catch (err) {
                      setToast(`生成 720p 编辑代理失败（已回退原画预览）：${formatApiError(err)}`, 'warning');
                      return;
                    }
                  }
                  setToast(next ? '已切换至代理流畅预览（导出自动重链接高清母版）' : '已切换至高清母版直出预览', 'info');
                }}
                className={`rounded-lg px-2 py-1 text-[11.5px] ${
                  useProxyMode ? 'bg-[var(--surface-raised)] text-[var(--text)]' : 'bg-[var(--accent-soft)] text-[var(--accent)]'
                }`}
              >
                {useProxyMode ? '代理' : '母版'}
              </button>
              {[
                { id: 'select', label: '选择', icon: MousePointer2 },
                { id: 'hand', label: '手型', icon: Hand },
                { id: 'trim', label: '修剪', icon: Box },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTool(item.id as 'select' | 'hand' | 'trim')}
                    className={`flex items-center gap-1 rounded-lg px-2.5 py-1 ${
                      tool === item.id ? 'bg-[var(--surface-raised)] text-[var(--text)] ring-1 ring-[var(--border)]' : 'text-[var(--muted)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 text-[var(--muted)]">
              <button type="button" onClick={() => setZoomPps((z) => computeTimelineZoom(z, 0.85))} aria-label="缩小时间线">
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <StudioSlider
                value={zoomPps}
                min={14}
                max={120}
                step={1}
                defaultValue={32}
                ariaLabel="时间线缩放"
                className="w-24"
                onValueChange={(val) => setZoomPps(Math.round(val))}
              />
              <button type="button" onClick={() => setZoomPps((z) => computeTimelineZoom(z, 1.15))} aria-label="放大时间线">
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div
            ref={timelineScrollRef}
            onMouseDown={(e) => {
              if (tool !== 'hand' || !timelineScrollRef.current) return;
              handPanRef.current = { active: true, startX: e.clientX, scrollLeft: timelineScrollRef.current.scrollLeft };
            }}
            onMouseMove={(e) => {
              if (!handPanRef.current.active || !timelineScrollRef.current) return;
              timelineScrollRef.current.scrollLeft = handPanRef.current.scrollLeft - (e.clientX - handPanRef.current.startX);
            }}
            onMouseUp={() => {
              handPanRef.current.active = false;
            }}
            onMouseLeave={() => {
              handPanRef.current.active = false;
            }}
            className={`relative flex-1 overflow-y-auto overflow-x-auto ${tool === 'hand' ? 'cursor-grab active:cursor-grabbing select-none' : ''}`}
          >
            <div className="sticky top-0 z-20 flex h-7 items-center border-b border-[var(--border-subtle)] bg-[var(--surface)]">
              <div className="timecode w-[142px] shrink-0 border-r border-[var(--border-subtle)] px-3 text-[12px] font-semibold text-[var(--accent)]">
                {formatTimecode(playheadFrame, tlFpsInt)}
              </div>
              {(() => {
                const totalSec = totalFrames / tlFps;
                const rawStep = 76 / Math.max(10, zoomPps);
                const tickStepSec = [1, 2, 5, 10, 15, 30, 60].find((s) => s >= rawStep) ?? 60;
                const tickCount = Math.max(2, Math.ceil(totalSec / tickStepSec) + 1);
                const rulerMinWidth = Math.max(480, Math.ceil((totalSec + tickStepSec) * zoomPps));
                return (
                  <div
                    className="relative flex h-full flex-1 cursor-pointer items-center"
                    style={{ minWidth: `${rulerMinWidth}px` }}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const x = Math.max(0, e.clientX - rect.left);
                      setPlayheadFrame(snapFrameIfEnabled(x / pxPerFrame));
                    }}
                  >
                    {Array.from({ length: tickCount }).map((_, i) => {
                      const sec = i * tickStepSec;
                      return (
                        <span
                          key={i}
                          style={{ left: i === 0 ? '8px' : `${Math.round(sec * zoomPps)}px` }}
                          className="timecode pointer-events-none absolute bottom-0.5 text-[10px] text-[var(--muted-dim)]"
                        >
                          {formatTimecode(Math.round(sec * tlFpsInt), tlFpsInt)}
                        </span>
                      );
                    })}
                    {timelineMarkers.map((mk, idx) => (
                      <button
                        key={`${mk.label}-${idx}`}
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setPlayheadFrame(mk.frame);
                        }}
                        style={{ left: `${Math.round(mk.frame * pxPerFrame)}px` }}
                        title={mk.label}
                        className="absolute top-0 z-20 rounded-b bg-[var(--cinema-mark)] px-1 text-[9px] font-semibold text-white"
                      >
                        {mk.label.split('@')[0]}
                      </button>
                    ))}
                    <div style={{ left: `${playheadLeftPx}px` }} className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 bg-[var(--accent)]">
                      <span className="absolute -left-1.5 top-0 h-2.5 w-3 rounded-b-sm bg-[var(--accent)]" />
                    </div>
                  </div>
                );
              })()}
            </div>

            <div className="relative divide-y divide-[var(--border-subtle)]">
              {displayTracks.map((track) => (
                <div key={track.id} className="flex h-[36px] items-center">
                  <div className="flex h-full w-[142px] shrink-0 items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--surface)] px-3 text-[12px]">
                    <div className="flex items-center gap-1.5 truncate">
                      <span className="font-semibold text-[var(--text)]">{track.id}</span>
                      <span className="truncate text-[var(--muted)]">{track.name}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[var(--muted-dim)]">
                      <button type="button" onClick={() => toggleTrackFlag(project.id, track.id, 'muted')} className="hover:text-[var(--text)]">
                        {track.kind === 'audio' ? (
                          track.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />
                        ) : track.muted ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button type="button" onClick={() => toggleTrackFlag(project.id, track.id, 'locked')} className="hover:text-[var(--text)]">
                        {track.locked ? <Lock className="h-3.5 w-3.5 text-[var(--accent)]" /> : <Unlock className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  <DropTrackLane
                    track={track}
                    selectedClipId={selectedClipId}
                    pxPerFrame={pxPerFrame}
                    playheadLeftPx={playheadLeftPx}
                    tool={tool}
                    fpsInt={tlFpsInt}
                    snapFrame={snapMoveFrameIfEnabled}
                    onSelectClip={(cid, kind) => {
                      setSelectedClipId(cid);
                      const targetTab: 'video' | 'audio' | 'subtitle' | 'brand' =
                        kind === 'audio'
                          ? 'audio'
                          : kind === 'subtitle'
                            ? 'subtitle'
                            : kind === 'graphic'
                              ? 'brand'
                              : 'video';
                      setInspectorTab(targetTab);
                      if (tool === 'trim') {
                        const entry = allClips.find((e) => e.clip.id === cid);
                        const target = entry?.clip;
                        if (target) {
                          if (entry.track.locked) {
                            setToast('当前轨道已锁定，请先解锁后再编辑');
                            return;
                          }
                          const insideOffset =
                            playheadFrame > target.timeline_start_frame + 12 &&
                            playheadFrame < target.timeline_start_frame + target.timeline_duration_frames
                              ? playheadFrame - target.timeline_start_frame
                              : Math.max(12, target.timeline_duration_frames - 12);
                          updateClip(project.id, cid, { timeline_duration_frames: insideOffset });
                          setToast(`已将「${target.label}」修剪至 ${formatShortDuration(insideOffset)}（Ctrl+Z 可撤销）`);
                        }
                      }
                    }}
                    onMoveClip={(cid, nextStartFrame) => {
                      updateClip(project.id, cid, { timeline_start_frame: nextStartFrame });
                      setToast(`已移动片段至 ${formatTimecode(nextStartFrame, tlFpsInt)}（Ctrl+Z 可撤销）`, 'info');
                    }}
                    onTrimClip={(cid, nextDurationFrames) => {
                      updateClip(project.id, cid, { timeline_duration_frames: nextDurationFrames });
                      setToast(`已微调片段时长至 ${formatShortDuration(nextDurationFrames, tlFpsInt)}（Ctrl+Z 可撤销）`, 'info');
                    }}
                    onClipMenuAction={(action, clip, ownerTrack) => {
                      if (action === 'split') {
                        if (ownerTrack.locked) {
                          setToast('当前轨道已锁定，请先解锁后再分割', 'warning');
                          return;
                        }
                        const inside =
                          playheadFrame > clip.timeline_start_frame &&
                          playheadFrame < clip.timeline_start_frame + clip.timeline_duration_frames;
                        const splitAt = inside
                          ? playheadFrame
                          : Math.round(clip.timeline_start_frame + clip.timeline_duration_frames / 2);
                        splitClip(project.id, clip.id, splitAt);
                        return;
                      }
                      if (action === 'duplicate') {
                        if (ownerTrack.locked) {
                          setToast('当前轨道已锁定，请先解锁后再复制', 'warning');
                          return;
                        }
                        appendClipToTrack(project.id, ownerTrack.id, {
                          asset_id: clip.asset_id,
                          shot_id: clip.shot_id,
                          label: `${clip.label} (副本)`,
                          text: clip.text,
                          duration_frames: clip.timeline_duration_frames,
                          preview_url: clip.preview_url || undefined,
                        });
                        setToast(`已复制片段「${clip.label}」至 ${ownerTrack.id} 轨道`, 'success');
                        return;
                      }
                      if (action === 'reverse') {
                        if (ownerTrack.locked) {
                          setToast('当前轨道已锁定，请先解锁后再调整倒放', 'warning');
                          return;
                        }
                        const nextRev = !clip.speed?.reverse;
                        updateClip(project.id, clip.id, {
                          speed: { num: clip.speed?.num ?? 1, den: clip.speed?.den ?? 1, reverse: nextRev },
                        });
                        setToast(nextRev ? `已开启「${clip.label}」倒放` : `已恢复「${clip.label}」正向播放`, 'success');
                        return;
                      }
                      if (action === 'extract_frame') {
                        openStudioDrawer('video', {
                          assetId: resolveRealClipAssetId(clip),
                          previewUrl: clip.preview_url || undefined,
                          shotId: clip.shot_id,
                          subMode: 'extract_frame',
                        });
                        return;
                      }
                      if (action === 'ai_edit') {
                        const aid = resolveRealClipAssetId(clip);
                        if (ownerTrack.kind === 'audio') {
                          openStudioDrawer('audio', {
                            assetId: aid,
                            previewUrl: clip.preview_url || undefined,
                            subMode: 'audio_clean',
                          });
                        } else if (isClipImage(clip)) {
                          openStudioDrawer('image', {
                            assetId: aid,
                            previewUrl: clip.preview_url || undefined,
                            shotId: clip.shot_id,
                            subMode: 'image_edit',
                          });
                        } else {
                          openStudioDrawer('video', {
                            assetId: aid,
                            previewUrl: clip.preview_url || undefined,
                            shotId: clip.shot_id,
                            subMode: 'video_edit',
                          });
                        }
                        return;
                      }
                      if (action === 'ripple_delete') {
                        deleteClip(project.id, clip.id, true);
                      }
                    }}
                    onDropBinClip={(tid, data) => {
                      const isShot = Boolean(data.shot_id);
                      const rawAssetId = typeof data.asset_id === 'string' ? data.asset_id.trim() : '';
                      const previewUrl = data.preview_url ? String(data.preview_url) : undefined;
                      const resolvedAssetId = rawAssetId || extractAssetIdFromPreviewUrl(previewUrl) || (isShot ? '' : 'clip');
                      if (isShot && !resolvedAssetId) {
                        setToast(`分镜「${String(data.label || '未命名分镜')}」尚未生成可用画面资产，请先生成画面后再拖入轨道`);
                        return;
                      }
                      appendClipToTrack(project.id, tid, {
                        asset_id: resolvedAssetId,
                        shot_id: isShot ? String(data.shot_id) : undefined,
                        label: String(data.label || '新素材'),
                        duration_frames: Number(data.duration_frames || 120),
                        preview_url: previewUrl,
                      });
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        </section>
        </>
        )}

        <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={project} defaultFormat={exportDefaultFormat} />
      </div>
    </AppShell>
  );
};
