import React, { useEffect, useRef, useState } from 'react';

import type { AssetRecord } from '@/lib/types';

export interface HoverMediaProps {
  assetId?: string;
  asset?: AssetRecord;
  src?: string;
  proxySrc?: string;
  poster?: string;
  alt?: string;
  debounceMs?: number;
  className?: string;
}

/** 统一防抖悬浮视频预览：150ms 防抖、代理优先、失败自动回退原片或封面。 */
export const HoverMedia: React.FC<HoverMediaProps> = ({
  assetId,
  asset,
  src,
  proxySrc,
  poster,
  alt = '',
  debounceMs = 150,
  className = '',
}) => {
  const id = asset?.id ?? assetId ?? '';
  const posterUrl = poster ?? (id ? `/api/v1/assets/${id}/thumbnail` : '');
  const originalUrl = src ?? (id ? `/api/v1/assets/${id}/content` : '');
  const preferredUrl =
    proxySrc ??
    asset?.proxy_url ??
    (asset?.proxy_ids?.[0] ? `/api/v1/assets/${asset.proxy_ids[0]}/content` : undefined) ??
    originalUrl;

  const timerRef = useRef<number | null>(null);
  const [active, setActive] = useState(false);
  const [videoUrl, setVideoUrl] = useState(preferredUrl);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setVideoUrl(preferredUrl);
    setBroken(false);
  }, [preferredUrl]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const handleEnter = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setActive(true);
    }, debounceMs);
  };

  const handleLeave = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setActive(false);
  };

  const handleError = () => {
    if (videoUrl !== originalUrl && originalUrl) {
      setVideoUrl(originalUrl);
    } else {
      setBroken(true);
    }
  };

  return (
    <div
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      className={`relative overflow-hidden bg-black ${className}`}
    >
      {posterUrl && <img src={posterUrl} alt={alt} loading="lazy" className="h-full w-full object-cover" />}
      {active && !broken && videoUrl && (
        <video
          key={videoUrl}
          autoPlay
          muted
          loop
          playsInline
          src={videoUrl}
          onError={handleError}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </div>
  );
};
