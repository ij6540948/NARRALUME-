import React from 'react';
import { ImageOff } from 'lucide-react';

/** 主控素材的封面图：视频取首帧，图片取缩略图。 */
export const thumbnailOf = (url?: string | null): string | undefined => url?.replace(/(\/api\/v1\/assets\/[^/]+)\/content$/, '$1/thumbnail') || undefined;

/** 镜头或项目的画面。还没有画面就明说，不拿别的图顶替。 */
export const Frame: React.FC<{ src?: string | null; alt: string; className?: string; empty?: string }> = ({ src, alt, className = '', empty = '还没有画面' }) => {
  const thumb = thumbnailOf(src);
  if (thumb) return <img src={thumb} alt={alt} draggable={false} className={className} />;
  return (
    <div role="img" aria-label={`${alt}：${empty}`} className={`flex flex-col items-center justify-center gap-1.5 bg-[var(--surface-raised)] text-[12px] text-[var(--muted-dim)] ${className}`}>
      <ImageOff className="h-5 w-5" aria-hidden="true" />
      <span>{empty}</span>
    </div>
  );
};

/** 素材的小图。 */
export const small = (asset?: string | null) => (asset ? `/api/v1/assets/${asset}/thumbnail` : null);
