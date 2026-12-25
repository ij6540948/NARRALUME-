import React from 'react';
import { Clapperboard } from 'lucide-react';

/** 主控素材的封面图：视频取首帧，图片取缩略图。 */
export const thumbnailOf = (url?: string | null): string | undefined =>
  url?.replace(/(\/api\/v1\/assets\/[^/]+)\/content$/, '$1/thumbnail') || undefined;

/**
 * 影院取景器空镜片槽（Cinema Viewfinder Slate）：
 * 有真实画面时全出血展示；尚无片源时呈现专业电影暗房取景框与清晰状态，消灭死板灰框。
 */
export const Frame: React.FC<{ src?: string | null; alt: string; className?: string; empty?: string }> = ({
  src,
  alt,
  className = '',
  empty = '还没有画面',
}) => {
  const thumb = thumbnailOf(src);
  if (thumb) return <img src={thumb} alt={alt} draggable={false} className={className} />;

  return (
    <div
      role="img"
      aria-label={empty ? `${alt}：${empty}` : alt}
      className={`cinema-viewfinder relative flex flex-col items-center justify-center gap-1.5 overflow-hidden select-none text-white/60 ${className}`}
    >
      <span aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2.5 h-2.5 w-2.5 border-l border-t border-white/20" />
      <span aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2.5 h-2.5 w-2.5 border-r border-t border-white/20" />
      <span aria-hidden="true" className="pointer-events-none absolute bottom-2.5 left-2.5 h-2.5 w-2.5 border-b border-l border-white/20" />
      <span aria-hidden="true" className="pointer-events-none absolute bottom-2.5 right-2.5 h-2.5 w-2.5 border-b border-r border-white/20" />

      {empty ? (
        <>
          <Clapperboard className="h-4 w-4 text-white/40" aria-hidden="true" />
          <span className="px-2 text-center text-[11.5px] font-medium tracking-wide text-white/55">{empty}</span>
        </>
      ) : (
        <Clapperboard className="h-3.5 w-3.5 text-white/30" aria-hidden="true" />
      )}
    </div>
  );
};

/** 素材的小图。 */
export const small = (asset?: string | null) => (asset ? `/api/v1/assets/${asset}/thumbnail` : null);
