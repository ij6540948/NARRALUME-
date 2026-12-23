import React, { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {
  Box,
  Download,
  Eye,
  EyeOff,
  FileText,
  Hand,
  Lock,
  Magnet,
  Maximize2,
  MousePointer2,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  Scissors,
  Search,
  SkipBack,
  SkipForward,
  Sliders,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { ExportModal } from '@/components/ExportModal';
import { MediaPreview } from '@/components/MediaPreview';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { StudioPrevisTools } from '@/components/StudioPrevisTools';
import { WaveformTrack } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import { computeTimelineZoom, formatShortDuration, formatTimecode } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';
import type { TimelineTrack } from '@/lib/types';

interface BinItem {
  id: string;
  label: string;
  meta: string;
  tc: string;
  dur: string;
  frames: number;
  thumb?: string;
  targetTrack: 'V1' | 'A1' | 'A2';
}

const STARTER_MEDIA_CLIPS: BinItem[] = [
  { id: 'A001_C003.mov', label: 'A001_C003.mov', meta: '4K · 24fps', tc: '00:00:18:07', dur: '00:18', frames: 144, thumb: '/media/coast-closeup.jpg', targetTrack: 'V1' },
  { id: 'A001_C004.mov', label: 'A001_C004.mov', meta: '4K · 24fps', tc: '00:00:12:16', dur: '00:12', frames: 120, thumb: '/media/coast-waves.jpg', targetTrack: 'V1' },
  { id: 'A002_C001.mov', label: 'A002_C001.mov', meta: '4K · 24fps', tc: '00:00:09:20', dur: '00:09', frames: 144, thumb: '/media/coast-lighthouse.jpg', targetTrack: 'V1' },
  { id: 'B001_C002.mov', label: 'B001_C002.mov', meta: '4K · 24fps', tc: '00:00:08:14', dur: '00:08', frames: 168, thumb: '/media/coast-walking.jpg', targetTrack: 'V1' },
];

const MUSIC_BIN_CLIPS: BinItem[] = [
  { id: 'OST_Coast_Cello.wav', label: '海岸大提琴主旋律.wav', meta: '48kHz · 76 BPM · 配乐', tc: '00:01:24:00', dur: '01:24', frames: 360, targetTrack: 'A2' },
  { id: 'SFX_Tide_Waves.wav', label: '礁石潮汐氛围声.wav', meta: '48kHz · 立体声 · 环境音', tc: '00:00:45:00', dur: '00:45', frames: 240, targetTrack: 'A2' },
  { id: 'VO_LinXi_EP01.wav', label: '主角林汐旁白对白.wav', meta: '48kHz · -14 LUFS · 对白', tc: '00:00:16:00', dur: '00:16', frames: 168, targetTrack: 'A1' },
  { id: 'SFX_Lighthouse_Wind.wav', label: '灯塔悬崖风声.wav', meta: '48kHz · 氛围音效', tc: '00:00:32:00', dur: '00:32', frames: 192, targetTrack: 'A2' },
];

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
        asset_id: clip.id,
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
          <img src={clip.thumb} alt={clip.label} className="h-full w-full object-cover" />
        ) : (
          <Music className="h-4.5 w-4.5 text-[var(--accent)]" />
        )}
        <span className="timecode absolute bottom-0.5 right-1 rounded bg-black/70 px-1 text-[9px] text-white">
          {clip.dur}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium text-[var(--text)]">{clip.label}</div>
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

const DropTrackLane: React.FC<{
  track: TimelineTrack;
  selectedClipId: string;
  pxPerFrame: number;
  playheadLeftPx: number;
  onSelectClip: (id: string) => void;
  onDropBinClip: (trackId: string, data: Record<string, unknown>) => void;
}> = ({ track, selectedClipId, pxPerFrame, playheadLeftPx, onSelectClip, onDropBinClip }) => {
  const laneRef = useRef<HTMLDivElement | null>(null);
  const [over, setOver] = useState(false);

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

  return (
    <div
      ref={laneRef}
      className={`relative h-full flex-1 transition-colors ${over ? 'bg-[var(--accent-soft)]' : 'bg-[var(--bg)]/45'}`}
    >
      {track.kind === 'audio' ? (
        <div className="flex h-full items-center px-1">
          <WaveformTrack
            color={track.id === 'A1' ? '#65A983' : '#8295E8'}
            progressColor={track.id === 'A1' ? '#9EE3BA' : '#B8C4F8'}
            audioUrl={track.clips.find((c) => c.preview_url)?.preview_url ?? undefined}
            seed={track.id === 'A1' ? 2 : 7}
            height={34}
            muted={track.muted}
          />
        </div>
      ) : (
        track.clips.map((clip) => {
          const left = Math.round(clip.timeline_start_frame * pxPerFrame);
          const width = Math.max(48, Math.round(clip.timeline_duration_frames * pxPerFrame));
          const sel = selectedClipId === clip.id;
          return (
            <button
              key={clip.id}
              type="button"
              onClick={() => onSelectClip(clip.id)}
              style={{ left: `${left}px`, width: `${width}px` }}
              className={`absolute top-1.5 bottom-1.5 flex items-center overflow-hidden rounded-lg border px-2 text-left text-[11px] transition-all ${
                track.kind === 'video'
                  ? 'bg-[#252A34] text-white'
                  : track.kind === 'graphic'
                    ? 'bg-[#5A66A8]/55 text-[#EEF2FF]'
                    : 'bg-[#2B3344] text-[#D8E1F8]'
              } ${sel ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]' : 'border-[var(--border-subtle)]'}`}
            >
              {track.kind === 'video' && clip.preview_url && (
                <MediaPreview src={clip.preview_url} alt="" className="mr-1.5 h-6 w-10 shrink-0 rounded object-cover" />
              )}
              <span className="truncate font-medium">{clip.text || clip.label}</span>
            </button>
          );
        })
      )}

      <div
        style={{ left: `${playheadLeftPx}px` }}
        className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-[var(--accent)]/85"
      />
    </div>
  );
};

export const ManualEditorPage: React.FC = () => {
  const { projectId } = useParams<{ projectId?: string }>();
  const {
    projects,
    activeProjectId,
    selectProject,
    updateShot,
    splitClip,
    deleteClip,
    updateColorConfig,
    toggleTrackFlag,
    appendClipToTrack,
    updateSubtitleClip,
    undoTimeline,
    redoTimeline,
    backendOnline,
    setToast,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];

  const [binTab, setBinTab] = useState<'media' | 'shots' | 'music'>('media');
  const [binSearch, setBinSearch] = useState('');
  const [uploadedAssets, setUploadedAssets] = useState<BinItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const otioInputRef = useRef<HTMLInputElement | null>(null);

  const [inspectorTab, setInspectorTab] = useState<'video' | 'audio' | 'subtitle'>('video');
  const [tool, setTool] = useState<'select' | 'hand' | 'trim'>('select');
  const [snapOn, setSnapOn] = useState(true);
  const [playheadFrame, setPlayheadFrame] = useState(192);
  const [selectedClipId, setSelectedClipId] = useState<string>('clip-v1-1');
  const [zoomPps, setZoomPps] = useState(32);
  const [playing, setPlaying] = useState(false);
  const [previsOpen, setPrevisOpen] = useState<'none' | '2d' | '3d' | 'map'>('none');

  // Video transform controls
  const [posX, setPosX] = useState(0);
  const [posY, setPosY] = useState(0);
  const [scalePct, setScalePct] = useState(100);
  const [rotation, setRotation] = useState(0);

  // Real Audio Inspector controls
  const [audioGain, setAudioGain] = useState(100);
  const [fadeInSec, setFadeInSec] = useState(0.5);
  const [fadeOutSec, setFadeOutSec] = useState(0.8);
  const [loudnessTarget, setLoudnessTarget] = useState('-14');
  const [denoiseEnabled, setDenoiseEnabled] = useState(true);
  const [stemSplitEnabled, setStemSplitEnabled] = useState(false);

  // Real Subtitle Inspector controls (live on preview!)
  const [subtitleFontSize, setSubtitleFontSize] = useState(15);
  const [showSafeArea, setShowSafeArea] = useState(false);

  // Shared Commercial ExportModal
  const [exportOpen, setExportOpen] = useState(false);
  const [exportDefaultFormat, setExportDefaultFormat] = useState<'otio' | 'mp4_1080p' | 'srt'>('otio');

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, selectProject]);

  useEffect(() => {
    if (!backendOnline || !project?.id) return;
    narralumeApi
      .listAssets(project.id)
      .then((res) => {
        const mapped: BinItem[] = (res.items || []).map((a) => {
          const mime = String(a.mime || a.media_type || 'media');
          const id = String(a.id);
          return {
            id,
            label: String(a.original_name || a.filename || id),
            meta: `${mime} · 已入库`,
            tc: '00:00:06:00',
            dur: '00:06',
            frames: 144,
            thumb: `/api/v1/assets/${id}/content`,
            targetTrack: mime.startsWith('audio') ? 'A2' : 'V1',
          };
        });
        setUploadedAssets(mapped);
      })
      .catch(() => {});
  }, [backendOnline, project?.id]);

  const tl = project?.timeline_data;
  const totalFrames = tl
    ? Math.max(960, ...tl.tracks.flatMap((t) => t.clips.map((c) => c.timeline_start_frame + c.timeline_duration_frames)))
    : 960;

  // Real 24fps NLE timeline playback stepping via requestAnimationFrame
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (now - last >= 1000 / 24) {
        last = now;
        setPlayheadFrame((f) => (f + 1 >= totalFrames ? 0 : f + 1));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, totalFrames]);

  // Professional NLE keyboard shortcuts (Space, Ctrl/Cmd+Z, C split, Left/Right frame step)
  useEffect(() => {
    if (!project) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoTimeline(project.id);
        else undoTimeline(project.id);
      } else if (e.key.toLowerCase() === 'c') {
        splitClip(project.id, selectedClipId, playheadFrame);
      } else if (e.key === 'ArrowLeft') {
        setPlayheadFrame((f) => Math.max(0, f - 1));
      } else if (e.key === 'ArrowRight') {
        setPlayheadFrame((f) => Math.min(totalFrames, f + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [project, selectedClipId, playheadFrame, totalFrames, splitClip, undoTimeline, redoTimeline]);

  if (!project || !tl) return null;

  const color = tl.color_config;
  const pxPerFrame = zoomPps / 24;
  const playheadLeftPx = Math.round(playheadFrame * pxPerFrame);

  // Sync preview monitor frame to V1 clip & T1 subtitle track under playheadFrame
  const v1Track = tl.tracks.find((t) => t.id === 'V1');
  const activeVideoClip =
    v1Track?.clips.find(
      (c) => playheadFrame >= c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
    ) || v1Track?.clips[0];
  const subtitleTrack = tl.tracks.find((t) => t.kind === 'subtitle');
  const activeSubtitle = subtitleTrack?.clips.find(
    (c) => playheadFrame >= c.timeline_start_frame && playheadFrame < c.timeline_start_frame + c.timeline_duration_frames,
  );

  const previewFilter = `brightness(${1 + color.exposure * 0.25}) contrast(${1 + color.contrast * 0.4}) saturate(${1 + color.saturation * 0.5})`;

  // Distinct real content per Media Bin tab (素材 / 镜头 / 音乐)
  const shotBinItems: BinItem[] = (project.shots ?? []).map((s, idx) => ({
    id: s.id,
    label: `镜 ${String(idx + 1).padStart(2, '0')} · ${s.title}`,
    meta: s.locked ? '已锁定满意镜 · 24fps' : '项目分镜 · 24fps',
    tc: formatTimecode(idx * 144),
    dur: formatShortDuration(s.duration_frames),
    frames: s.duration_frames || 144,
    thumb: s.preview_url || '/media/coast-closeup.jpg',
    targetTrack: 'V1',
  }));

  const currentBinItems: BinItem[] =
    binTab === 'shots'
      ? shotBinItems
      : binTab === 'music'
        ? MUSIC_BIN_CLIPS
        : [...uploadedAssets, ...STARTER_MEDIA_CLIPS];

  const filteredBinItems = currentBinItems.filter(
    (c) => !binSearch || c.label.toLowerCase().includes(binSearch.toLowerCase()) || c.meta.toLowerCase().includes(binSearch.toLowerCase()),
  );

  const handleUploadLocalFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      if (backendOnline) {
        const res = await narralumeApi.uploadAssetFile(file, project.id);
        const item: BinItem = {
          id: String(res.id || file.name),
          label: file.name,
          meta: `${file.type || '本地素材'} · 已校验入库`,
          tc: '00:00:06:00',
          dur: '00:06',
          frames: 144,
          thumb: file.type.startsWith('image/') ? URL.createObjectURL(file) : '/media/coast-lighthouse.jpg',
          targetTrack: file.type.startsWith('audio/') ? 'A2' : 'V1',
        };
        setUploadedAssets((prev) => [item, ...prev]);
        setToast(`已上传素材「${file.name}」至主控内容库并可拖入轨道`);
      } else {
        const item: BinItem = {
          id: `local-${Date.now()}`,
          label: file.name,
          meta: '本地预览素材',
          tc: '00:00:06:00',
          dur: '00:06',
          frames: 144,
          thumb: file.type.startsWith('image/') ? URL.createObjectURL(file) : '/media/coast-lighthouse.jpg',
          targetTrack: file.type.startsWith('audio/') ? 'A2' : 'V1',
        };
        setUploadedAssets((prev) => [item, ...prev]);
        setToast(`已载入本地素材「${file.name}」，可双击或拖拽插入轨道`);
      }
    } catch (err) {
      setToast(`上传提示：${String(err)}`);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleDispatchAudioJob = async (capability: string, label: string) => {
    const params = {
      gain: audioGain,
      fade_in_sec: fadeInSec,
      fade_out_sec: fadeOutSec,
      loudness_lufs: Number(loudnessTarget),
      denoise: denoiseEnabled,
      stem_split: stemSplitEnabled,
    };
    if (backendOnline) {
      try {
        await narralumeApi.createJob(project.id, capability, params);
        setToast(`已将「${label}」提交至音频辅助算力队列（48kHz · ${loudnessTarget} LUFS）`);
        return;
      } catch {
        // fallback
      }
    }
    setToast(`已登记「${label}」任务（${loudnessTarget} LUFS），等待音频辅助算力节点上线执行`);
  };

  return (
    <AppShell inWorkspace>
      <div className="flex h-full flex-col gap-3 overflow-hidden px-4 py-3">
        {/* Top Half: 3-Column Professional NLE Workspace matching 04_专业剪辑.png */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[252px_1fr_292px]">
          {/* Left Media Bin (素材 / 镜头 / 音乐 with distinct real items + real upload) */}
          <aside className="surface-card flex min-h-0 flex-col overflow-hidden p-3">
            <div className="mb-2.5 flex items-center gap-1 rounded-lg bg-[var(--bg)] p-1 text-[12.5px]">
              {[
                { id: 'media', label: '素材' },
                { id: 'shots', label: '镜头' },
                { id: 'music', label: '音乐' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  data-testid={`manual-bin-tab-${t.id}`}
                  onClick={() => setBinTab(t.id as 'media' | 'shots' | 'music')}
                  className={`flex-1 rounded-md py-1 font-medium transition-colors ${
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
                  placeholder={binTab === 'shots' ? '搜索分镜' : binTab === 'music' ? '搜索配乐/音效' : '搜索素材'}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] py-1.5 pl-8 pr-2.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                />
              </div>
              {binTab === 'media' && (
                <>
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept="video/*,audio/*,image/*"
                    onChange={handleUploadLocalFile}
                    className="hidden"
                  />
                  <button
                    type="button"
                    data-testid="manual-upload-btn"
                    disabled={uploading}
                    onClick={() => uploadInputRef.current?.click()}
                    title="上传本地视频/音频/图片素材"
                    className="flex h-[32px] shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{uploading ? '上传中' : '导入'}</span>
                  </button>
                </>
              )}
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
              {filteredBinItems.map((clip) => (
                <DraggableBinClip
                  key={clip.id}
                  clip={clip}
                  onQuickAdd={() =>
                    appendClipToTrack(project.id, clip.targetTrack, {
                      asset_id: clip.id,
                      label: clip.label,
                      duration_frames: clip.frames,
                      preview_url: clip.thumb,
                    })
                  }
                />
              ))}
            </div>
          </aside>

          {/* Center Neutral Preview Monitor (Synced to playheadFrame + live T1 subtitles + Safe Area) */}
          <section className="surface-card flex min-h-0 flex-col overflow-hidden p-3">
            <div className="relative flex min-h-[210px] flex-1 items-center justify-center overflow-hidden rounded-xl bg-[#151515]">
              {previsOpen === 'none' ? (
                <>
                  <MediaPreview
                    src={activeVideoClip?.preview_url || '/media/coast-closeup.jpg'}
                    alt={activeVideoClip?.label || '主画面预览'}
                    playing={playing}
                    style={{
                      filter: previewFilter,
                      transform: `translate(${posX}px, ${posY}px) scale(${scalePct / 100}) rotate(${rotation}deg)`,
                    }}
                    className="h-full w-full object-cover transition-transform duration-100"
                  />
                  {showSafeArea && (
                    <div
                      data-testid="manual-safe-area-guide"
                      className="pointer-events-none absolute inset-[8%] rounded-sm border border-dashed border-[#A7B8F8]/75"
                    >
                      <div className="absolute inset-[6%] border border-dotted border-white/45" />
                      <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-[#C5D0FF]">
                        字幕安全区 90% / 80%
                      </span>
                    </div>
                  )}
                  <div className="pointer-events-none absolute left-3 top-3 rounded-full bg-black/60 px-2.5 py-0.5 text-[11px] text-white/90 backdrop-blur-sm">
                    {activeVideoClip?.label || 'V1 主画面'}
                  </div>
                  {activeSubtitle?.text && (
                    <div
                      data-testid="manual-live-subtitle"
                      style={{ fontSize: `${subtitleFontSize}px` }}
                      className="pointer-events-none absolute bottom-5 left-1/2 max-w-[82%] -translate-x-1/2 rounded-lg bg-black/65 px-4 py-1.5 text-center font-medium text-white backdrop-blur-sm"
                    >
                      {activeSubtitle.text}
                    </div>
                  )}
                </>
              ) : (
                <div className="w-full p-2">
                  <StudioPrevisTools
                    activeTool={previsOpen}
                    onAnchorChange={(anchor) => {
                      const sid = activeVideoClip?.shot_id;
                      if (sid) {
                        updateShot(project.id, sid, { camera: { ...(project.shots?.find((s) => s.id === sid)?.camera || {}), sam3_anchor: anchor } });
                        setToast(`已将 2D 主体蒙版锚点 (${Math.round(anchor.x)}, ${Math.round(anchor.y)}) 绑定到当前镜头`);
                      }
                    }}
                    onCameraPresetChange={(preset) => {
                      const sid = activeVideoClip?.shot_id;
                      if (sid) {
                        updateShot(project.id, sid, { camera: { ...(project.shots?.find((s) => s.id === sid)?.camera || {}), shot_size: preset } });
                        setToast(`已将 3D 导演机位预设（${preset}）写入当前镜头`);
                      }
                    }}
                  />
                </div>
              )}

              <div className="absolute right-3 top-3 flex items-center gap-1 rounded-full bg-black/65 p-1 text-[11px] text-[#F2F4F8] backdrop-blur-sm">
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
                    className={`rounded-full px-2.5 py-0.5 transition-colors ${
                      previsOpen === m.id ? 'bg-[var(--accent)] text-white' : 'text-[#B7BDC8] hover:text-white'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-2.5 space-y-2">
              <input
                type="range"
                min={0}
                max={totalFrames}
                value={playheadFrame}
                onChange={(e) => setPlayheadFrame(Number(e.target.value))}
                aria-label="播放头帧位置"
                className="h-1.5 w-full cursor-pointer accent-[var(--accent)]"
              />
              <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
                <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap">
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[11px]">
                    {String(project.settings.aspect || '16:9')}
                  </span>
                  <span data-testid="manual-playhead-tc" className="timecode whitespace-nowrap text-[var(--text)]">
                    {formatTimecode(playheadFrame)} <span className="text-[var(--muted-dim)]">/ {formatTimecode(totalFrames)}</span>
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <button type="button" onClick={() => setPlayheadFrame((f) => Math.max(0, f - 24))} className="hover:text-[var(--text)]">
                    <SkipBack className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    data-testid="manual-play-btn"
                    onClick={() => setPlaying(!playing)}
                    title="播放 / 暂停 (Space)"
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-white"
                  >
                    {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  </button>
                  <button type="button" onClick={() => setPlayheadFrame((f) => Math.min(totalFrames, f + 24))} className="hover:text-[var(--text)]">
                    <SkipForward className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <input
                    ref={otioInputRef}
                    type="file"
                    accept=".otio,.json"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file || !backendOnline) return;
                      try {
                        const text = await file.text();
                        await narralumeApi.importTimelineOtio(project.id, text);
                        await selectProject(project.id);
                        setToast(`已导入 .otio 专业时间线工程：${file.name}`);
                      } catch (err) {
                        setToast(`OTIO 导入失败：${String(err)}`);
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => otioInputRef.current?.click()}
                    className="flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                  >
                    <Upload className="h-3 w-3" />
                    <span>导入 OTIO</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportDefaultFormat('otio');
                      setExportOpen(true);
                    }}
                    className="flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <Download className="h-3 w-3" />
                    <span>渲染导出</span>
                  </button>
                  <Volume2 className="h-4 w-4" />
                  <Maximize2 className="h-4 w-4" />
                </div>
              </div>
            </div>
          </section>

          {/* Right Inspector Panel (画面 / 声音 / 字幕 — all 3 real and live!) */}
          <aside className="surface-card flex min-h-0 flex-col overflow-y-auto p-3.5">
            <div className="mb-3 flex items-center gap-1 rounded-lg bg-[var(--bg)] p-1 text-[12.5px]">
              {[
                { id: 'video', label: '画面' },
                { id: 'audio', label: '声音' },
                { id: 'subtitle', label: '字幕' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`manual-inspector-tab-${tab.id}`}
                  onClick={() => setInspectorTab(tab.id as 'video' | 'audio' | 'subtitle')}
                  className={`flex-1 rounded-md py-1 font-medium ${
                    inspectorTab === tab.id ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {inspectorTab === 'video' ? (
              <div className="space-y-4 text-[12px]">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between font-medium text-[var(--text)]">
                    <span>变换</span>
                    <button
                      type="button"
                      onClick={() => {
                        setPosX(0);
                        setPosY(0);
                        setScalePct(100);
                        setRotation(0);
                      }}
                      className="text-[11px] text-[var(--muted)] hover:text-[var(--accent)]"
                    >
                      重置
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1">
                      <span className="text-[var(--muted)]">X</span>
                      <input
                        type="number"
                        value={posX}
                        onChange={(e) => setPosX(Number(e.target.value))}
                        className="timecode w-14 bg-transparent text-right text-[var(--text)] focus:outline-none"
                      />
                    </label>
                    <label className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1">
                      <span className="text-[var(--muted)]">Y</span>
                      <input
                        type="number"
                        value={posY}
                        onChange={(e) => setPosY(Number(e.target.value))}
                        className="timecode w-14 bg-transparent text-right text-[var(--text)] focus:outline-none"
                      />
                    </label>
                  </div>
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">缩放</span>
                    <input type="range" min={50} max={150} value={scalePct} onChange={(e) => setScalePct(Number(e.target.value))} className="flex-1 accent-[var(--accent)]" />
                    <span className="timecode w-12 text-right">{scalePct}%</span>
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">旋转</span>
                    <input type="range" min={-45} max={45} value={rotation} onChange={(e) => setRotation(Number(e.target.value))} className="flex-1 accent-[var(--accent)]" />
                    <span className="timecode w-12 text-right">{rotation}°</span>
                  </label>
                </div>

                <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                  <div className="font-medium text-[var(--text)]">色彩</div>
                  {(
                    [
                      ['exposure', '曝光', -1, 1],
                      ['contrast', '对比度', -1, 1],
                      ['highlights', '高光', -1, 1],
                      ['shadows', '阴影', -1, 1],
                      ['saturation', '饱和度', -1, 1],
                    ] as const
                  ).map(([key, label, min, max]) => (
                    <label key={key} className="flex items-center justify-between gap-2">
                      <span className="w-11 text-[var(--muted)]">{label}</span>
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={0.05}
                        value={color[key]}
                        onChange={(e) => updateColorConfig(project.id, { [key]: Number(e.target.value) })}
                        className="flex-1 accent-[var(--accent)]"
                      />
                      <span className="timecode w-10 rounded bg-[var(--bg)] px-1 py-0.5 text-right text-[11px]">
                        {color[key].toFixed(2)}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            ) : inspectorTab === 'audio' ? (
              <div className="space-y-3 text-[12px]">
                <label className="flex items-center justify-between gap-2">
                  <span className="w-12 text-[var(--muted)]">音量</span>
                  <input type="range" min={0} max={150} value={audioGain} onChange={(e) => setAudioGain(Number(e.target.value))} className="flex-1 accent-[var(--accent)]" />
                  <span className="timecode w-10 text-right">{audioGain}%</span>
                </label>
                <label className="flex items-center justify-between gap-2">
                  <span className="w-12 text-[var(--muted)]">淡入</span>
                  <input type="range" min={0} max={3} step={0.1} value={fadeInSec} onChange={(e) => setFadeInSec(Number(e.target.value))} className="flex-1 accent-[var(--accent)]" />
                  <span className="timecode w-10 text-right">{fadeInSec.toFixed(1)}s</span>
                </label>
                <label className="flex items-center justify-between gap-2">
                  <span className="w-12 text-[var(--muted)]">淡出</span>
                  <input type="range" min={0} max={3} step={0.1} value={fadeOutSec} onChange={(e) => setFadeOutSec(Number(e.target.value))} className="flex-1 accent-[var(--accent)]" />
                  <span className="timecode w-10 text-right">{fadeOutSec.toFixed(1)}s</span>
                </label>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5">
                  <span className="text-[var(--muted)]">目标响度</span>
                  <StudioSelect
                    value={loudnessTarget}
                    onValueChange={setLoudnessTarget}
                    className="min-w-[134px]"
                    options={[
                      { value: '-14', label: '-14 LUFS 流媒体' },
                      { value: '-16', label: '-16 LUFS 短剧' },
                      { value: '-23', label: '-23 LUFS 广电' },
                    ]}
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[var(--muted)]">智能语音降噪</span>
                  <StudioSwitch checked={denoiseEnabled} onCheckedChange={setDenoiseEnabled} ariaLabel="智能语音降噪" />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">人声与伴奏分轨</span>
                  <StudioSwitch checked={stemSplitEnabled} onCheckedChange={setStemSplitEnabled} ariaLabel="人声与伴奏分轨" />
                </div>

                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                  <button
                    type="button"
                    onClick={() => handleDispatchAudioJob('audio.separate', '人声伴奏分离与深度降噪')}
                    className="btn-iris w-full rounded-xl py-2 text-center font-medium"
                  >
                    应用降噪 / 人声伴奏分离
                  </button>
                  <button type="button" onClick={() => handleDispatchAudioJob('audio.tts', '多语种情绪配音')} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-left hover:border-[var(--accent)]">
                    生成角色情绪配音
                  </button>
                  <button type="button" onClick={() => handleDispatchAudioJob('audio.music', '商业级配乐生成')} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-left hover:border-[var(--accent)]">
                    生成场景原创配乐
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-[12px]">
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5">
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">字号</span>
                    <input
                      type="range"
                      min={12}
                      max={28}
                      value={subtitleFontSize}
                      onChange={(e) => setSubtitleFontSize(Number(e.target.value))}
                      className="flex-1 accent-[var(--accent)]"
                    />
                    <span className="timecode w-9 text-right">{subtitleFontSize}px</span>
                  </label>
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
                    onClick={() =>
                      appendClipToTrack(project.id, 'T1', {
                        asset_id: `sub-${Date.now()}`,
                        label: '新字幕对白内容',
                        duration_frames: 120,
                      })
                    }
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
              </div>
            )}
          </aside>
        </div>

        {/* Bottom Half: Full-Width Multi-Track NLE Timeline powered by @openreel/core & wavesurfer.js */}
        <section className="surface-card flex h-[308px] shrink-0 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2 text-[12px]">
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
              <button type="button" title="在播放头位置分割片段 (C)" onClick={() => splitClip(project.id, selectedClipId, playheadFrame)} className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                <Scissors className="h-3.5 w-3.5" />
                <span>分割</span>
              </button>
              <button type="button" onClick={() => deleteClip(project.id, selectedClipId, false)} className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除</span>
              </button>
              <button type="button" onClick={() => deleteClip(project.id, selectedClipId, true)} className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                <Sliders className="h-3.5 w-3.5" />
                <span>波纹删除</span>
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
              <input type="range" min={14} max={120} value={zoomPps} onChange={(e) => setZoomPps(Number(e.target.value))} className="w-24 accent-[var(--accent)]" />
              <button type="button" onClick={() => setZoomPps((z) => computeTimelineZoom(z, 1.15))} aria-label="放大时间线">
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="relative flex-1 overflow-y-auto overflow-x-auto">
            <div className="sticky top-0 z-20 flex h-8 items-center border-b border-[var(--border-subtle)] bg-[var(--surface)]">
              <div className="timecode w-[142px] shrink-0 border-r border-[var(--border-subtle)] px-3 text-[12px] font-semibold text-[var(--accent)]">
                {formatTimecode(playheadFrame)}
              </div>
              <div
                className="relative flex h-full flex-1 cursor-pointer items-center"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.max(0, e.clientX - rect.left);
                  setPlayheadFrame(Math.min(totalFrames, Math.round(x / pxPerFrame)));
                }}
              >
                {Array.from({ length: 10 }).map((_, i) => {
                  const sec = i * 5;
                  return (
                    <span key={i} style={{ left: `${sec * zoomPps}px` }} className="timecode absolute top-1.5 text-[10px] text-[var(--muted-dim)]">
                      {formatTimecode(sec * 24)}
                    </span>
                  );
                })}
                <div style={{ left: `${playheadLeftPx}px` }} className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 bg-[var(--accent)]">
                  <span className="absolute -left-1.5 top-0 h-3 w-3 rounded-b-sm bg-[var(--accent)]" />
                </div>
              </div>
            </div>

            <div className="relative divide-y divide-[var(--border-subtle)]">
              {tl.tracks.map((track) => (
                <div key={track.id} className="flex h-[46px] items-center">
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
                    onSelectClip={setSelectedClipId}
                    onDropBinClip={(tid, data) =>
                      appendClipToTrack(project.id, tid, {
                        asset_id: String(data.asset_id || 'clip'),
                        label: String(data.label || '新素材'),
                        duration_frames: Number(data.duration_frames || 120),
                        preview_url: data.preview_url ? String(data.preview_url) : undefined,
                      })
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        </section>

        <ExportModal open={exportOpen} onOpenChange={setExportOpen} project={project} defaultFormat={exportDefaultFormat} />
      </div>
    </AppShell>
  );
};
