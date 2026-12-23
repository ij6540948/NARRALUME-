import React, { useEffect, useRef, useState } from 'react';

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
 * Unified commercial media previewer supporting BOTH real generated videos (<video>)
 * and image keyframes (<img>). Automatically falls back from <video> to <img> for
 * extensionless `/api/v1/assets/{id}/content` URLs when the asset is actually an image.
 */
export const MediaPreview: React.FC<MediaPreviewProps> = ({
  src,
  mime,
  alt = '媒体预览',
  playing = false,
  muted = true,
  controls = false,
  className = 'h-full w-full object-cover',
  style,
}) => {
  const url = src || '/media/coast-closeup.jpg';
  const explicitVideo = Boolean(
    (mime && mime.startsWith('video/')) || VIDEO_EXT_RE.test(url) || url.startsWith('/api/v1/assets/'),
  );
  const [fallbackImage, setFallbackImage] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setFallbackImage(false);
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

  return <img src={url} alt={alt} style={style} className={className} />;
};
