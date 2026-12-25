import React from 'react';
import { AlertTriangle, Clapperboard, Eye, Film, Loader2, Lock, Send } from 'lucide-react';
import { Link } from 'react-router-dom';

import { translateSeriesRunState } from '@/lib/studioExtTypes';
import type { SeriesProductionStatus } from '@/lib/types';
import { HoverVideo } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

export function stateBadgeTone(state?: string | null): string {
  if (!state) return 'bg-[var(--surface-raised)] text-[var(--muted)]';
  if (state === 'SUCCEEDED') return 'bg-[var(--badge-done-bg)] text-[var(--badge-done-fg)]';
  if (state === 'RUNNING' || state === 'QUEUED') return 'bg-[var(--badge-active-bg)] text-[var(--badge-active-fg)]';
  if (state === 'FAILED') return 'bg-[var(--error-soft)] text-[var(--error)]';
  if (state.startsWith('PAUSED') || state.startsWith('WAITING')) return 'bg-[var(--warning-soft)] text-[var(--warning)]';
  return 'bg-[var(--surface-raised)] text-[var(--muted)]';
}

export interface SeriesEpisodesListProps {
  episodes: SeriesProductionStatus['episodes'];
  loading: boolean;
  currentProjectId?: string;
  onPreview: (item: { title: string; assetId: string }) => void;
}

/** Episode-by-episode live readiness list with real playable previews and 4-mode workspace links. */
export const SeriesEpisodesList: React.FC<SeriesEpisodesListProps> = ({
  episodes,
  loading,
  currentProjectId,
  onPreview,
}) => {
  const setPublishing = useStudioStore((s) => s.setPublishing);
  return (
  <section className="surface-card overflow-hidden">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
        <Clapperboard className="h-4 w-4 text-[var(--accent)]" />
        <span>各分集实时推进与成片预览</span>
      </h3>
      <span className="metric-num text-[12px] text-[var(--muted)]">
        共 {episodes.length} 集 / 可播成片 {episodes.filter((e) => e.film_asset_id).length} 集
      </span>
    </header>

    {loading ? (
      <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-[var(--muted)]">
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        <span>正在读取整剧实时进度…</span>
      </div>
    ) : episodes.length === 0 ? (
      <div className="px-5 py-12 text-center text-[13px] text-[var(--muted)]">
        该剧集下暂无分集项目。可前往「统一渐进开工台」拆章建集，或在项目墙将作品归入此系列。
      </div>
    ) : (
      <ul data-testid="monitor-episodes-list" className="divide-y divide-[var(--border-subtle)]">
        {episodes.map((ep) => {
          const shotRatio = ep.shots_total > 0 ? Math.min(1, ep.shots_ready / ep.shots_total) : 0;
          const isCurrent = currentProjectId === ep.project_id;
          const needsReview =
            ep.run_state === 'FAILED' ||
            ep.run_state === 'WAITING_APPROVAL' ||
            ep.run_state === 'WAITING_AI_QUOTA';
          return (
            <li
              key={ep.project_id}
              data-testid={`monitor-episode-${ep.episode_number}`}
              className={`flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center ${isCurrent ? 'bg-[var(--accent-soft)]' : ''}`}
            >
              <div className="w-[128px] shrink-0">
                {ep.film_asset_id ? (
                  <button
                    type="button"
                    onClick={() => onPreview({ title: `第 ${ep.episode_number} 集 ${ep.title}`, assetId: ep.film_asset_id! })}
                    aria-label={`预览第 ${ep.episode_number} 集成片`}
                    className="group relative block w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] hover:border-[var(--accent)]"
                  >
                    <HoverVideo assetId={ep.film_asset_id} className="aspect-video w-full" />
                    <span className="absolute bottom-1 right-1 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10.5px] text-white">
                      <Eye className="h-3 w-3" />
                      <span>看片</span>
                    </span>
                  </button>
                ) : (
                  <div className="flex aspect-video w-full flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg)] text-[11.5px] text-[var(--muted-dim)]">
                    <Film className="mb-0.5 h-4 w-4" />
                    <span>待合成</span>
                  </div>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="metric-num rounded-md bg-[var(--surface-raised)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--text)]">
                    第 {ep.episode_number} 集
                  </span>
                  <span className="truncate text-[14px] font-medium text-[var(--text)]">{ep.title}</span>
                  <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${stateBadgeTone(ep.run_state)}`}>
                    {translateSeriesRunState(ep.run_state)}
                  </span>
                  {ep.shots_locked > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[11px] text-[var(--muted)]">
                      <Lock className="h-3 w-3" />
                      <span>镜头锁定 {ep.shots_locked}</span>
                    </span>
                  )}
                  {needsReview && (
                    <span className="inline-flex items-center gap-1 text-[12px] text-[var(--warning)]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>需人工复核</span>
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[12px] text-[var(--muted)]">
                  <div className="flex min-w-[176px] items-center gap-2">
                    <span className="metric-num shrink-0">镜头 {ep.shots_ready} / {ep.shots_total}</span>
                    {ep.shots_total > 0 && (
                      <div role="progressbar" aria-label={`第 ${ep.episode_number} 集镜头就绪比例`} aria-valuemin={0} aria-valuemax={ep.shots_total} aria-valuenow={ep.shots_ready} className="h-1.5 w-24 overflow-hidden rounded-full bg-[var(--surface-raised)]">
                        <div className="h-full w-full origin-left rounded-full bg-[var(--accent)]" style={{ transform: `scaleX(${shotRatio})` }} />
                      </div>
                    )}
                  </div>
                  <span className="metric-num">运行中 {ep.active_jobs}</span>
                  <span className="metric-num">排队/重试 {ep.waiting_jobs}</span>
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {ep.film_asset_id && (
                  <button
                    type="button"
                    data-testid={`monitor-episode-publish-${ep.episode_number}`}
                    onClick={() => setPublishing({ title: `第 ${ep.episode_number} 集 ${ep.title}`, assetId: ep.film_asset_id!, projectId: ep.project_id, runId: ep.run_id ?? undefined })}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                  >
                    <Send className="h-3 w-3" />
                    <span>发布</span>
                  </button>
                )}
                {([['guided', '引导'], ['assisted', '辅助'], ['manual', '剪辑'], ['auto', '自动']] as const).map(([m, label]) => (
                  <Link key={m} to={`/projects/${ep.project_id}/${m}`} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]">
                    {label}
                  </Link>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    )}
  </section>
  );
};
