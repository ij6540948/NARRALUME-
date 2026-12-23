import React, { useEffect, useRef, useState } from 'react';
import { Film } from 'lucide-react';

interface MediaPreviewProps {
  src?: string | null;
  mime?: string | null;
  alt?: string;
  playing?: boolean;
  muted?: boolean;
  controls?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)(\?|#|$)/i;

/**
 * Unified commercial media previewer supporting real generated videos (<video>) and images (<img>).
 * When no real media URL exists yet, renders an honest neutral studio empty-frame slate (ZERO fake stock images).
 */
export const MediaPreview: React.FC<MediaPreviewProps> = ({
  src,
  mime,
  alt = '待生成媒体',
  playing = false,
  muted = true,
  controls = false,
  className = 'h-full w-full object-cover',
  style,
}) => {
  const url = (src || '').trim();
  const explicitVideo = Boolean(
    url && ((mime && mime.startsWith('video/')) || VIDEO_EXT_RE.test(url) || url.startsWith('/api/v1/assets/')),
  );
  const [fallbackImage, setFallbackImage] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setFallbackImage(false);
    setImgFailed(false);
  }, [url, mime]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (playing) {
      el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [playing, url]);

  if (!url || imgFailed) {
    return (
      <div
        style={style}
        aria-label={alt}
        className={`flex flex-col items-center justify-center gap-1.5 bg-[#1B1D22] text-[#7D8596] ${className}`}
      >
        <Film className="h-5 w-5 opacity-60" />
        <span className="max-w-[90%] truncate px-2 text-[11px]">{alt || '待生成 / 待上传媒体'}</span>
      </div>
    );
  }

  if (explicitVideo && !fallbackImage && !(mime && mime.startsWith('image/'))) {
    return (
      <video
        ref={videoRef}
        src={url}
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

  return <img src={url} alt={alt} style={style} className={className} onError={() => setImgFailed(true)} />;
};
