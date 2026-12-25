import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Frame as FrameIcon, Maximize2, Minimize2, Monitor, Pause, Play, Radio } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router-dom';

import { Frame } from '@/components/Frame';
import { MediaVideoPlayer } from '@/components/ShotPlayer';
import { narralumeApi } from '@/lib/api';
import { openPreviewChannel, type PreviewSyncMessage } from '@/lib/previewChannel';

function formatTimecode(seconds: number, fps = 24): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalFrames = Math.floor(safe * fps);
  const ff = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

/**
 * Read-only detached second-screen preview window synced over native BroadcastChannel (A01-11).
 * Never mutates or duplicates the project; binds strictly to the canonical `projectId`.
 */
export const PreviewWindowPage: React.FC = () => {
  const { t } = useTranslation();
  const { projectId = '' } = useParams<{ projectId: string }>();
  const [searchParams] = useSearchParams();
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [syncedShotId, setSyncedShotId] = useState<string | null>(() => searchParams.get('shot'));
  const [syncedAssetId, setSyncedAssetId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [connected, setConnected] = useState(false);
  const [safeFrame, setSafeFrame] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const projectQuery = useQuery({
    queryKey: ['preview-project', projectId],
    queryFn: () => narralumeApi.getProject(projectId),
    enabled: Boolean(projectId),
    retry: 1,
  });
  const shotsQuery = useQuery({
    queryKey: ['preview-shots', projectId],
    queryFn: () => narralumeApi.listProjectShots(projectId),
    enabled: Boolean(projectId),
    retry: 1,
  });
  const assetsQuery = useQuery({
    queryKey: ['preview-assets', projectId],
    queryFn: () => narralumeApi.listAssets(projectId),
    enabled: Boolean(projectId),
    retry: 1,
  });

  useEffect(() => {
    if (!projectId) return;
    const channel = openPreviewChannel(projectId);
    const unsub = channel.subscribe((msg: PreviewSyncMessage) => {
      if (msg.source === 'preview') return;
      setConnected(true);
      if (msg.type === 'ping') {
        channel.post({ type: 'pong', source: 'preview' });
        return;
      }
      if ('shotId' in msg && msg.shotId !== undefined) setSyncedShotId(msg.shotId ?? null);
      if ('assetId' in msg && msg.assetId !== undefined) setSyncedAssetId(msg.assetId ?? null);
      if ('currentTime' in msg && typeof msg.currentTime === 'number') setCurrentTime(msg.currentTime);
      if (msg.type === 'play') setPlaying(true);
      else if (msg.type === 'pause') setPlaying(false);
      else if (msg.type === 'state' && typeof msg.playing === 'boolean') setPlaying(msg.playing);
    });
    channel.post({ type: 'ping', source: 'preview' });
    return () => {
      unsub();
      channel.close();
    };
  }, [projectId]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const project = projectQuery.data;
  const shots = shotsQuery.data?.items ?? project?.shots ?? [];
  const assets = assetsQuery.data?.items ?? [];
  const fps = project?.timeline_data?.fps ? Math.max(1, Math.round(project.timeline_data.fps.num / project.timeline_data.fps.den)) : 24;

  const activeShot = useMemo(() => {
    if (syncedShotId) {
      const matched = shots.find((s) => s.id === syncedShotId);
      if (matched) return matched;
    }
    return shots.find((s) => Boolean(s.preview_url)) ?? shots[0] ?? null;
  }, [shots, syncedShotId]);

  const mediaSource = useMemo(() => {
    if (syncedAssetId) {
      const asset = assets.find((a) => a.id === syncedAssetId);
      const url = asset?.proxy_url || (asset?.proxy_ids?.[0] ? `/api/v1/assets/${asset.proxy_ids[0]}/content` : `/api/v1/assets/${syncedAssetId}/content`);
      return { url, isVideo: !asset || asset.mime.startsWith('video/'), label: asset?.original_name ?? '' };
    }
    if (activeShot?.preview_url) {
      return { url: activeShot.preview_url, isVideo: Boolean(activeShot.preview_mime?.startsWith('video/')), label: activeShot.title };
    }
    const filmId = project?.settings?.film?.asset_id;
    if (filmId) return { url: `/api/v1/assets/${filmId}/content`, isVideo: true, label: project?.title ?? '' };
    return null;
  }, [syncedAssetId, assets, activeShot, project]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !mediaSource?.isVideo) return;
    if (Number.isFinite(currentTime) && Math.abs(el.currentTime - currentTime) > 0.25) {
      try {
        el.currentTime = currentTime;
      } catch {
        // Video metadata may not be loaded yet; ignored until loadedmetadata.
      }
    }
    if (playing) void el.play().catch(() => undefined);
    else el.pause();
  }, [currentTime, playing, mediaSource?.url, mediaSource?.isVideo]);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (stageRef.current) await stageRef.current.requestFullscreen();
    } catch {
      // Browser rejected fullscreen outside gesture.
    }
  };

  if (projectQuery.isLoading) {
    return <div className="flex h-screen items-center justify-center bg-[var(--preview)] text-[14px] text-[var(--muted)]">{t('preview.loading')}</div>;
  }
  if (projectQuery.isError || !project) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-[var(--bg)] p-6 text-center">
        <p className="text-[16px] font-medium text-[var(--text)]">{t('preview.projectMissing')}</p>
        <Link to="/" className="btn-iris rounded-full px-5 py-2 text-[13.5px]">{t('preview.backHome')}</Link>
      </div>
    );
  }

  return (
    <div ref={stageRef} data-testid="preview-window" className="flex h-screen w-full flex-col overflow-hidden bg-[var(--preview)] text-[var(--text)]">
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg)] px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <Monitor className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="truncate text-[14px] font-medium">{project.title}</span>
          <span data-testid="preview-readonly-badge" className="hidden rounded-md bg-[var(--surface-raised)] px-2 py-0.5 text-[11.5px] text-[var(--muted)] sm:inline">
            {t('preview.readOnlyBadge')}
          </span>
          <span data-testid="preview-sync-status" className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] ${connected ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : 'bg-[var(--surface)] text-[var(--muted)]'}`}>
            <Radio className="h-3 w-3" aria-hidden="true" />
            {connected ? t('preview.connected') : t('preview.idle')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {activeShot && (
            <span data-testid="preview-shot-label" className="hidden max-w-[220px] truncate text-[12.5px] text-[var(--muted)] md:inline">
              {t('preview.shotLabel', { order: activeShot.order, title: activeShot.title })}
            </span>
          )}
          <span data-testid="preview-timecode" className="timecode rounded-md border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1 text-[12.5px] text-[var(--text)]">
            {formatTimecode(currentTime, fps)}
          </span>
          <button
            type="button"
            data-testid="preview-play-state"
            onClick={() => setPlaying((v) => !v)}
            aria-label={playing ? t('preview.paused') : t('preview.playing')}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)]"
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            data-testid="preview-safe-frame-btn"
            onClick={() => setSafeFrame((v) => !v)}
            aria-pressed={safeFrame}
            title={safeFrame ? t('preview.safeAreaOn') : t('preview.safeAreaOff')}
            className={`flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] ${safeFrame ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'}`}
          >
            <FrameIcon className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{t('preview.safeArea')}</span>
          </button>
          <button
            type="button"
            data-testid="preview-fullscreen-btn"
            onClick={() => void toggleFullscreen()}
            aria-label={isFullscreen ? t('preview.exitFullscreen') : t('preview.fullscreen')}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} data-testid="preview-stage" className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
        {mediaSource ? (
          mediaSource.isVideo ? (
            <MediaVideoPlayer
              videoRef={videoRef}
              src={mediaSource.url}
              testId="preview-video"
              ariaLabel={mediaSource.label || project.title}
              playsInline
              onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              className="h-full max-h-full w-full max-w-full rounded-lg"
            />
          ) : (
            <img data-testid="preview-image" src={mediaSource.url} alt={mediaSource.label || project.title} className="max-h-full max-w-full rounded-lg object-contain" />
          )
        ) : (
          <Frame src={project.cover_url} alt={project.title} empty={t('preview.noMedia')} className="h-full max-h-[540px] w-full max-w-[960px] rounded-xl object-contain" />
        )}
        {safeFrame && (
          <div aria-hidden="true" data-testid="preview-safe-overlay" className="pointer-events-none absolute inset-[8%] rounded-sm border border-dashed border-[var(--accent)]/80" />
        )}
      </main>

      {shots.length > 0 && (
        <footer data-testid="preview-shot-strip" className="flex shrink-0 items-center gap-2 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--bg)] px-4 py-2">
          {shots.map((shot) => {
            const selected = activeShot?.id === shot.id && !syncedAssetId;
            return (
              <button
                key={shot.id}
                type="button"
                onClick={() => {
                  setSyncedAssetId(null);
                  setSyncedShotId(shot.id);
                  setCurrentTime(0);
                }}
                className={`shrink-0 rounded-lg border px-2.5 py-1 text-[12px] ${selected ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'}`}
              >
                #{shot.order} {shot.title}
              </button>
            );
          })}
        </footer>
      )}
    </div>
  );
};

export default PreviewWindowPage;
