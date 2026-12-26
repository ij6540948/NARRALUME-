import React, { useEffect, useRef, useState } from 'react';
import { Clapperboard } from 'lucide-react';

interface MediaPreviewProps {
  src?: string | null;
  fallbackSrc?: string | null;
  mime?: string | null;
  alt?: string;
  compact?: boolean;
  playing?: boolean;
  muted?: boolean;
  controls?: boolean;
  seekTimeSec?: number;
  className?: string;
  style?: React.CSSProperties;
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)(\?|#|$)/i;

/**
 * Unified commercial media previewer supporting real generated videos (<video>) and images (<img>).
 * When no real media URL exists yet, renders a refined architectural cinema viewfinder slate (ZERO fake stock images).
 */
export const MediaPreview: React.FC<MediaPreviewProps> = ({
  src,
  fallbackSrc,
  mime,
  alt = '待生成媒体',
  compact = false,
  playing = false,
  muted = true,
  controls = false,
  seekTimeSec,
  className = 'h-full w-full object-cover',
  style,
}) => {
  const url = (src || '').trim();
  const isThumbEndpoint = /\/api\/v1\/assets\/[^/]+\/thumbnail(\?|#|$)/i.test(url);
  const explicitVideo = Boolean(
    url && !isThumbEndpoint && ((mime && mime.startsWith('video/')) || VIDEO_EXT_RE.test(url) || url.startsWith('/api/v1/assets/')),
  );
  const [fallbackImage, setFallbackImage] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [fallbackImgFailed, setFallbackImgFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setFallbackImage(false);
    setImgFailed(false);
    setFallbackImgFailed(false);
  }, [url, mime, fallbackSrc]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (playing) {
      el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [playing, url]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || typeof seekTimeSec !== 'number' || !Number.isFinite(seekTimeSec) || seekTimeSec < 0) return;
    // Sync paused scrub immediately; when playing, only re-seek if drift exceeds 0.45s
    const applySeek = () => {
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : undefined;
      const target = dur ? Math.min(Math.max(0, seekTimeSec), Math.max(0, dur - 0.04)) : Math.max(0, seekTimeSec);
      const threshold = playing ? 0.45 : 0.06;
      if (Math.abs(el.currentTime - target) > threshold) {
        try {
          el.currentTime = target;
        } catch {
          // ignore if video metadata not ready yet
        }
      }
    };
    if (el.readyState >= 1) {
      applySeek();
    } else {
      el.addEventListener('loadedmetadata', applySeek, { once: true });
      return () => el.removeEventListener('loadedmetadata', applySeek);
    }
  }, [seekTimeSec, playing, url]);

  if ((!url || imgFailed) && fallbackSrc && !fallbackImgFailed) {
    return (
      <img
        src={fallbackSrc}
        alt={alt}
        loading="lazy"
        style={style}
        className={className}
        onError={() => setFallbackImgFailed(true)}
      />
    );
  }

  if (!url || imgFailed) {
    return (
      <div
        style={style}
        aria-label={alt}
        className={`relative flex flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-[#191918] via-[#131312] to-[#0D0D0C] text-[#9A978F] ${className}`}
      >
        {/* Subtle Cinema Director Viewfinder Framing Corners */}
        <span aria-hidden="true" className={`pointer-events-none absolute border-l border-t border-white/18 ${compact ? 'left-1.5 top-1.5 h-2 w-2' : 'left-3 top-3 h-3 w-3'}`} />
        <span aria-hidden="true" className={`pointer-events-none absolute border-r border-t border-white/18 ${compact ? 'right-1.5 top-1.5 h-2 w-2' : 'right-3 top-3 h-3 w-3'}`} />
        <span aria-hidden="true" className={`pointer-events-none absolute border-b border-l border-white/18 ${compact ? 'bottom-1.5 left-1.5 h-2 w-2' : 'bottom-3 left-3 h-3 w-3'}`} />
        <span aria-hidden="true" className={`pointer-events-none absolute border-b border-r border-white/18 ${compact ? 'bottom-1.5 right-1.5 h-2 w-2' : 'bottom-3 right-3 h-3 w-3'}`} />
        <div className="flex flex-col items-center gap-1.5 px-3 text-center">
          <Clapperboard className={compact ? 'h-3.5 w-3.5 text-white/40' : 'h-4.5 w-4.5 text-white/35'} />
          {!compact && (
            <span className="max-w-[200px] truncate whitespace-nowrap text-[11px] font-medium tracking-wide text-white/55">
              {alt || '待生成 / 待上传媒体'}
            </span>
          )}
        </div>
      </div>
    );
  }

  if (explicitVideo && !fallbackImage && !(mime && mime.startsWith('image/'))) {
    return (
      <video
        ref={videoRef}
        src={url}
        preload="metadata"
        muted={muted}
        loop
        playsInline
        controls={controls}
        style={style}
        className={className}
        onError={() => setFallbackImage(true)}
      />
    );
  }

  return <img src={url} alt={alt} loading="lazy" style={style} className={className} onError={() => setImgFailed(true)} />;
};
