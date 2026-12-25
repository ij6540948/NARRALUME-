import React from 'react';
import { Film, Lock, Music, SlidersHorizontal, Subtitles, Volume2 } from 'lucide-react';

import { MediaPreview } from '@/components/MediaPreview';
import { formatShortDuration } from '@/lib/nleCore';
import type { ShotItem, TimelineState } from '@/lib/types';

interface LiveMiniTrackAssemblyProps {
  shots: ShotItem[];
  timeline?: TimelineState | null;
  activeShotIdx: number;
  activeJobShotId?: string | null;
  onSelectShot: (idx: number) => void;
  onOpenManual: () => void;
  title?: string;
}

/**
 * Synchronized Visual Filmstrip & Multi-Track Assembly Rail for Auto Factory & AI Director.
 * Keeps the living film (V1 video shots, A1 dialogue, A2 music, T1 subtitles) as the visual hero
 * instead of hiding production behind static text cards.
 */
export const LiveMiniTrackAssembly: React.FC<LiveMiniTrackAssemblyProps> = ({
  shots,
  timeline,
  activeShotIdx,
  activeJobShotId,
  onSelectShot,
  onOpenManual,
  title = '实时多轨成片装配轨',
}) => {
  const tracks = timeline?.tracks || [];
  const a1Clips = tracks.find((t) => t.id === 'A1' || (t.kind === 'audio' && t.name.includes('对白')))?.clips || [];
  const a2Clips = tracks.find((t) => t.id === 'A2' || (t.kind === 'audio' && t.name.includes('音乐')))?.clips || [];
  const t1Clips = tracks.find((t) => t.kind === 'subtitle')?.clips || [];
  const totalFrames = Math.max(
    1,
    shots.reduce((acc, s) => acc + Math.max(24, s.duration_frames || 72), 0),
  );
  const renderedCount = shots.filter((s) => Boolean(s.preview_url)).length;

  return (
    <section
      data-testid="live-mini-track-assembly"
      className="surface-card overflow-hidden p-3.5"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12.5px]">
          <Film className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span className="font-semibold text-[var(--text)]">{title}</span>
          <span className="timecode rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
            {renderedCount}/{shots.length} 镜有画面 · 总长 {formatShortDuration(totalFrames)}
          </span>
        </div>
        <button
          type="button"
          onClick={onOpenManual}
          className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
        >
          <SlidersHorizontal className="h-3 w-3" />
          <span>进入完整多轨精剪</span>
        </button>
      </div>

      {/* V1 Visual Filmstrip Track */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="timecode w-10 shrink-0 text-[10.5px] font-semibold text-[var(--muted)]">V1 画面</span>
          <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto pb-0.5">
            {shots.length === 0 ? (
              <div className="flex h-14 w-full items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] text-[11.5px] text-[var(--muted-dim)]">
                分镜生成后将在此按真实时长实时装配每个镜头片段
              </div>
            ) : (
              shots.map((shot, idx) => {
                const pct = Math.max(8, ((shot.duration_frames || 72) / totalFrames) * 100);
                const isSelected = idx === activeShotIdx;
                const isGenerating =
                  activeJobShotId === shot.id ||
                  ['running', 'generating', 'leased'].includes(String(shot.status || '').toLowerCase());
                return (
                  <button
                    key={shot.id}
                    type="button"
                    onClick={() => onSelectShot(idx)}
                    style={{ flexBasis: `${pct}%`, minWidth: '88px' }}
                    className={`group relative h-14 flex-1 overflow-hidden rounded-lg border text-left transition-all ${
                      isSelected
                        ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40'
                        : isGenerating
                          ? 'border-emerald-400/70 ring-1 ring-emerald-400/35'
                          : 'border-[var(--border-subtle)] hover:border-[var(--border)]'
                    } bg-[#10100F]`}
                  >
                    <MediaPreview compact src={shot.preview_url} alt={shot.title} className="h-full w-full object-cover opacity-85 group-hover:opacity-100" />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/82 via-black/15 to-transparent" />
                    <div className="absolute inset-x-1.5 top-1 flex items-center justify-between gap-1 text-[9.5px] text-white">
                      <span className="timecode rounded bg-black/65 px-1 font-semibold">
                        S{String(idx + 1).padStart(2, '0')}
                      </span>
                      <div className="flex items-center gap-1">
                        {isGenerating && (
                          <span className="rounded-full bg-emerald-500/85 px-1.5 py-0.2 text-[9px] font-semibold">
                            渲染中
                          </span>
                        )}
                        {shot.locked && <Lock className="h-2.5 w-2.5 text-amber-300" />}
                      </div>
                    </div>
                    <div className="absolute inset-x-1.5 bottom-1 flex items-center justify-between gap-1 text-[10px] text-white/92">
                      <span className="truncate font-medium">{shot.title}</span>
                      <span className="timecode shrink-0 text-[9px] text-white/70">
                        {((shot.duration_frames || 72) / 24).toFixed(1)}s
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Synchronized Audio (A1/A2) & Subtitle (T1) Real Occupancy Strip */}
        <div className="grid grid-cols-1 gap-1.5 pt-0.5 md:grid-cols-3">
          <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-2.5 py-1.5 text-[11px]">
            <Volume2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span className="font-medium text-[var(--text)]">A1 对白轨</span>
            <span className="timecode ml-auto text-[var(--muted)]">
              {a1Clips.length > 0 ? `${a1Clips.length} 段真实音频已入轨` : '待配音入轨'}
            </span>
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-2.5 py-1.5 text-[11px]">
            <Music className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span className="font-medium text-[var(--text)]">A2 音乐轨</span>
            <span className="timecode ml-auto text-[var(--muted)]">
              {a2Clips.length > 0 ? `${a2Clips.length} 段配乐（已启闪避）` : '待配乐入轨'}
            </span>
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-2.5 py-1.5 text-[11px]">
            <Subtitles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span className="font-medium text-[var(--text)]">T1 字幕轨</span>
            <span className="timecode ml-auto text-[var(--muted)]">
              {t1Clips.length > 0 ? `${t1Clips.length} 条字幕已对齐` : '待生成字幕'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
