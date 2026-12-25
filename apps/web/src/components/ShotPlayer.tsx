import React from 'react';
import {
  MediaControlBar,
  MediaController,
  MediaFullscreenButton,
  MediaLoadingIndicator,
  MediaMuteButton,
  MediaPlayButton,
  MediaPlaybackRateButton,
  MediaTimeDisplay,
  MediaTimeRange,
  MediaVolumeRange,
} from 'media-chrome/react';

import { Frame } from './Frame';
import type { ShotItem } from '@/lib/types';

export interface MediaVideoPlayerProps {
  src: string;
  poster?: string;
  autoPlay?: boolean;
  muted?: boolean;
  loop?: boolean;
  playsInline?: boolean;
  showFullscreen?: boolean;
  testId?: string;
  ariaLabel?: string;
  className?: string;
  videoClassName?: string;
  videoRef?: React.Ref<HTMLVideoElement>;
  onEnded?: React.ReactEventHandler<HTMLVideoElement>;
  onLoadedMetadata?: React.ReactEventHandler<HTMLVideoElement>;
  onTimeUpdate?: React.ReactEventHandler<HTMLVideoElement>;
  onPlay?: React.ReactEventHandler<HTMLVideoElement>;
  onPause?: React.ReactEventHandler<HTMLVideoElement>;
}

const CHROME_STYLE: React.CSSProperties = {
  ['--media-primary-color' as string]: '#f2f4f8',
  ['--media-secondary-color' as string]: 'rgba(23, 24, 27, 0.84)',
  ['--media-control-background' as string]: 'transparent',
  ['--media-control-hover-background' as string]: 'rgba(130, 149, 232, 0.28)',
  ['--media-range-track-background' as string]: 'rgba(242, 244, 248, 0.22)',
  ['--media-range-bar-color' as string]: 'var(--accent, #8295e8)',
  ['--media-range-thumb-background' as string]: '#f2f4f8',
  ['--media-font-family' as string]: 'inherit',
  ['--media-font-size' as string]: '12px',
  ['--media-control-padding' as string]: '6px 8px',
};

/** 统一成熟开源视频播放器（media-chrome）：倍速、音量、进度条、全屏、键盘控制与叙光主题一致。 */
export const MediaVideoPlayer: React.FC<MediaVideoPlayerProps> = ({
  src,
  poster,
  autoPlay = false,
  muted = false,
  loop = false,
  playsInline = true,
  showFullscreen = true,
  testId,
  ariaLabel,
  className = '',
  videoClassName = '',
  videoRef,
  onEnded,
  onLoadedMetadata,
  onTimeUpdate,
  onPlay,
  onPause,
}) => (
  <MediaController
    style={CHROME_STYLE}
    className={`relative block overflow-hidden bg-black ${className}`}
  >
    <video
      ref={videoRef}
      key={src}
      slot="media"
      data-testid={testId}
      aria-label={ariaLabel}
      src={src}
      poster={poster}
      autoPlay={autoPlay}
      muted={muted}
      loop={loop}
      playsInline={playsInline}
      onEnded={onEnded}
      onLoadedMetadata={onLoadedMetadata}
      onTimeUpdate={onTimeUpdate}
      onPlay={onPlay}
      onPause={onPause}
      className={`h-full w-full bg-black object-contain ${videoClassName}`}
    />
    <MediaLoadingIndicator slot="centered-chrome" noAutohide />
    <MediaControlBar className="w-full bg-gradient-to-t from-black/85 via-black/55 to-transparent px-1.5 py-1">
      <MediaPlayButton />
      <MediaTimeRange />
      <MediaTimeDisplay showDuration />
      <MediaMuteButton />
      <MediaVolumeRange className="max-w-[76px]" />
      <MediaPlaybackRateButton rates={[0.5, 1, 1.25, 1.5, 2]} />
      {showFullscreen && <MediaFullscreenButton />}
    </MediaControlBar>
  </MediaController>
);

/** 播放镜头的真实画面：视频使用统一 media-chrome 播放器，图片静态显示，没有就明说。 */
export const ShotPlayer: React.FC<{ shot?: ShotItem; autoPlay?: boolean; onEnded?: () => void; className?: string; empty?: string }> = ({
  shot,
  autoPlay = false,
  onEnded,
  className = '',
  empty,
}) =>
  shot?.preview_url && shot.preview_mime?.startsWith('video/') ? (
    <MediaVideoPlayer
      src={shot.preview_url}
      autoPlay={autoPlay}
      onEnded={onEnded}
      testId="shot-video"
      ariaLabel={shot.title}
      className={className}
    />
  ) : (
    <Frame src={shot?.preview_url} alt={shot?.title ?? '画面'} empty={empty} className={`object-contain ${className}`} />
  );
