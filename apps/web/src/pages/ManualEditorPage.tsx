import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  Box,
  Eye,
  EyeOff,
  Hand,
  Lock,
  Magnet,
  Maximize2,
  MousePointer2,
  Pause,
  Play,
  Redo2,
  Scissors,
  Search,
  SkipBack,
  SkipForward,
  Sliders,
  Trash2,
  Undo2,
  Unlock,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { StudioPrevisTools } from '@/components/StudioPrevisTools';
import { WaveformTrack } from '@/components/WaveformTrack';
import { computeTimelineZoom, formatTimecode } from '@/lib/nleCore';
import { useStudioStore } from '@/store/useStudioStore';

const MEDIA_BIN_CLIPS = [
  { id: 'A001_C003.mov', meta: '4K · 24fps', tc: '00:00:18:07', dur: '00:18', thumb: '/media/coast-closeup.jpg' },
  { id: 'A001_C004.mov', meta: '4K · 24fps', tc: '00:00:12:16', dur: '00:12', thumb: '/media/coast-waves.jpg' },
  { id: 'A002_C001.mov', meta: '4K · 24fps', tc: '00:00:09:20', dur: '00:09', thumb: '/media/coast-lighthouse.jpg' },
  { id: 'B001_C002.mov', meta: '4K · 24fps', tc: '00:00:08:14', dur: '00:08', thumb: '/media/coast-walking.jpg' },
];

export const ManualEditorPage: React.FC = () => {
  const { projectId } = useParams<{ projectId?: string }>();
  const {
    projects,
    activeProjectId,
    selectProject,
    splitClip,
    deleteClip,
    updateColorConfig,
    toggleTrackFlag,
    undoTimeline,
    redoTimeline,
  } = useStudioStore();

  const pid = projectId || activeProjectId || projects[0]?.id || 'coast-light';
  const project = projects.find((p) => p.id === pid) || projects[0];

  const [binTab, setBinTab] = useState<'media' | 'shots' | 'music'>('media');
  const [inspectorTab, setInspectorTab] = useState<'video' | 'audio' | 'subtitle'>('video');
  const [tool, setTool] = useState<'select' | 'hand' | 'trim'>('select');
  const [snapOn, setSnapOn] = useState(true);
  const [playheadFrame, setPlayheadFrame] = useState(192);
  const [selectedClipId, setSelectedClipId] = useState<string>('clip-v1-1');
  const [zoomPps, setZoomPps] = useState(32);
  const [playing, setPlaying] = useState(false);
  const [previsOpen, setPrevisOpen] = useState<'none' | '2d' | '3d' | 'map'>('none');
  const [posX, setPosX] = useState(0);
  const [posY, setPosY] = useState(0);
  const [scalePct, setScalePct] = useState(100);
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    if (projectId) selectProject(projectId);
  }, [projectId, selectProject]);

  if (!project || !project.timeline_data) return null;

  const tl = project.timeline_data;
  const color = tl.color_config;
  const totalFrames = Math.max(
    960,
    ...tl.tracks.flatMap((t) => t.clips.map((c) => c.timeline_start_frame + c.timeline_duration_frames)),
  );
  const pxPerFrame = zoomPps / 24;
  const playheadLeftPx = Math.round(playheadFrame * pxPerFrame);

  const previewFilter = `brightness(${1 + color.exposure * 0.25}) contrast(${1 + color.contrast * 0.4}) saturate(${1 + color.saturation * 0.5})`;

  return (
    <AppShell inWorkspace>
      <div className="flex h-full flex-col gap-3 overflow-hidden px-4 py-3">
        {/* Top Half: 3-Column Professional NLE Workspace matching 04_专业剪辑.png */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[248px_1fr_286px]">
          {/* Left Media Bin */}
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
                  onClick={() => setBinTab(t.id as 'media' | 'shots' | 'music')}
                  className={`flex-1 rounded-md py-1 font-medium transition-colors ${
                    binTab === t.id ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="relative mb-2.5">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
              <input
                type="search"
                placeholder="搜索素材"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] py-1.5 pl-8 pr-2.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]"
              />
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
              {MEDIA_BIN_CLIPS.map((clip) => (
                <div
                  key={clip.id}
                  className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-2 hover:border-[var(--accent)]/60"
                >
                  <div className="relative h-12 w-20 shrink-0 overflow-hidden rounded-md bg-[#151515]">
                    <img src={clip.thumb} alt={clip.id} className="h-full w-full object-cover" />
                    <span className="timecode absolute bottom-0.5 right-1 rounded bg-black/70 px-1 text-[9px] text-white">
                      {clip.dur}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-medium text-[var(--text)]">{clip.id}</div>
                    <div className="mt-0.5 text-[10.5px] text-[var(--muted-dim)]">{clip.meta}</div>
                    <div className="timecode text-[10.5px] text-[var(--muted)]">{clip.tc}</div>
                  </div>
                </div>
              ))}
            </div>
          </aside>

          {/* Center Neutral Preview Monitor + Optional Collapsible Previs Tools */}
          <section className="surface-card flex min-h-0 flex-col overflow-hidden p-3">
            <div className="relative flex min-h-[210px] flex-1 items-center justify-center overflow-hidden rounded-xl bg-[#151515]">
              {previsOpen === 'none' ? (
                <img
                  src="/media/coast-closeup.jpg"
                  alt="主画面预览"
                  style={{
                    filter: previewFilter,
                    transform: `translate(${posX}px, ${posY}px) scale(${scalePct / 100}) rotate(${rotation}deg)`,
                  }}
                  className="h-full w-full object-cover transition-transform duration-150"
                />
              ) : (
                <div className="w-full p-2">
                  <StudioPrevisTools activeTool={previsOpen} />
                </div>
              )}

              {/* Subtle Collapsible Pro Previs Toggle Pill */}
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

            {/* Scrubber & Transport Controls */}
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
                <div className="flex items-center gap-3">
                  <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[11px]">
                    16:9
                  </span>
                  <span className="timecode text-[var(--text)]">
                    {formatTimecode(playheadFrame)} <span className="text-[var(--muted-dim)]">/ {formatTimecode(totalFrames)}</span>
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setPlayheadFrame((f) => Math.max(0, f - 24))}
                    className="hover:text-[var(--text)]"
                  >
                    <SkipBack className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlaying(!playing)}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-white"
                  >
                    {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlayheadFrame((f) => Math.min(totalFrames, f + 24))}
                    className="hover:text-[var(--text)]"
                  >
                    <SkipForward className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <Volume2 className="h-4 w-4" />
                  <Maximize2 className="h-4 w-4" />
                </div>
              </div>
            </div>
          </section>

          {/* Right Inspector Panel (画面 / 声音 / 字幕) */}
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
                    <input
                      type="range"
                      min={50}
                      max={150}
                      value={scalePct}
                      onChange={(e) => setScalePct(Number(e.target.value))}
                      className="flex-1 accent-[var(--accent)]"
                    />
                    <span className="timecode w-12 text-right">{scalePct}%</span>
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">旋转</span>
                    <input
                      type="range"
                      min={-45}
                      max={45}
                      value={rotation}
                      onChange={(e) => setRotation(Number(e.target.value))}
                      className="flex-1 accent-[var(--accent)]"
                    />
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
              <div className="space-y-3 text-[12px] text-[var(--muted)]">
                <div className="rounded-xl bg-[var(--bg)] p-3">
                  <div className="font-medium text-[var(--text)]">人声清晰度与降噪</div>
                  <p className="mt-1 leading-relaxed">输出采样率已锁定 48,000Hz，支持多轨人声/伴奏分离与智能响度归一化。</p>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-[12px] text-[var(--muted)]">
                <div className="rounded-xl bg-[var(--bg)] p-3">
                  <div className="font-medium text-[var(--text)]">字幕样式与双语时间轴</div>
                  <p className="mt-1 leading-relaxed">支持逐词时间码对齐、电影无衬线安全边距与一键导出标准字幕轨。</p>
                </div>
              </div>
            )}
          </aside>
        </div>

        {/* Bottom Half: Full-Width Multi-Track NLE Timeline powered by @openreel/core & wavesurfer.js */}
        <section className="surface-card flex h-[308px] shrink-0 flex-col overflow-hidden">
          {/* Timeline Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => undoTimeline(project.id)}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span>撤销</span>
              </button>
              <button
                type="button"
                onClick={() => redoTimeline(project.id)}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <Redo2 className="h-3.5 w-3.5" />
                <span>重做</span>
              </button>
              <span className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                onClick={() => splitClip(project.id, selectedClipId, playheadFrame)}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <Scissors className="h-3.5 w-3.5" />
                <span>分割</span>
              </button>
              <button
                type="button"
                onClick={() => deleteClip(project.id, selectedClipId, false)}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除</span>
              </button>
              <button
                type="button"
                onClick={() => deleteClip(project.id, selectedClipId, true)}
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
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
              <button
                type="button"
                onClick={() => setZoomPps((z) => computeTimelineZoom(z, 0.85))}
                aria-label="缩小时间线"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <input
                type="range"
                min={14}
                max={120}
                value={zoomPps}
                onChange={(e) => setZoomPps(Number(e.target.value))}
                className="w-24 accent-[var(--accent)]"
              />
              <button
                type="button"
                onClick={() => setZoomPps((z) => computeTimelineZoom(z, 1.15))}
                aria-label="放大时间线"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Timecode Ruler + 5 Multi-Track Lanes (V2, V1, T1, A1, A2) */}
          <div className="relative flex-1 overflow-y-auto overflow-x-auto">
            {/* Ruler Row */}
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
                    <span
                      key={i}
                      style={{ left: `${sec * zoomPps}px` }}
                      className="timecode absolute top-1.5 text-[10px] text-[var(--muted-dim)]"
                    >
                      {formatTimecode(sec * 24)}
                    </span>
                  );
                })}
                <div
                  style={{ left: `${playheadLeftPx}px` }}
                  className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 bg-[var(--accent)]"
                >
                  <span className="absolute -left-1.5 top-0 h-3 w-3 rounded-b-sm bg-[var(--accent)]" />
                </div>
              </div>
            </div>

            {/* 5 Tracks */}
            <div className="relative divide-y divide-[var(--border-subtle)]">
              {tl.tracks.map((track) => (
                <div key={track.id} className="flex h-[46px] items-center">
                  {/* Track Header */}
                  <div className="flex h-full w-[142px] shrink-0 items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--surface)] px-3 text-[12px]">
                    <div className="flex items-center gap-1.5 truncate">
                      <span className="font-semibold text-[var(--text)]">{track.id}</span>
                      <span className="truncate text-[var(--muted)]">{track.name}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[var(--muted-dim)]">
                      <button
                        type="button"
                        onClick={() => toggleTrackFlag(project.id, track.id, 'muted')}
                        className="hover:text-[var(--text)]"
                      >
                        {track.kind === 'audio' ? (
                          track.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />
                        ) : track.muted ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleTrackFlag(project.id, track.id, 'locked')}
                        className="hover:text-[var(--text)]"
                      >
                        {track.locked ? <Lock className="h-3.5 w-3.5 text-[var(--accent)]" /> : <Unlock className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  {/* Track Clip Lane */}
                  <div className="relative h-full flex-1 bg-[var(--bg)]/45">
                    {track.kind === 'audio' ? (
                      <div className="flex h-full items-center px-1">
                        <WaveformTrack
                          color={track.id === 'A1' ? '#65A983' : '#8295E8'}
                          progressColor={track.id === 'A1' ? '#9EE3BA' : '#B8C4F8'}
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
                            onClick={() => setSelectedClipId(clip.id)}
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
                              <img
                                src={clip.preview_url}
                                alt=""
                                className="mr-1.5 h-6 w-10 shrink-0 rounded object-cover"
                              />
                            )}
                            <span className="truncate font-medium">{clip.label}</span>
                          </button>
                        );
                      })
                    )}

                    {/* Vertical Playhead Line */}
                    <div
                      style={{ left: `${playheadLeftPx}px` }}
                      className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-[var(--accent)]/85"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
};
