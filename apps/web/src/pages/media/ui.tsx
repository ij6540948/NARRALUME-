import React from 'react';
import { Loader2 } from 'lucide-react';

export const PRIMARY = 'btn-iris flex items-center justify-center gap-2 rounded-full px-5 py-2 text-[13.5px] font-medium disabled:opacity-50';
export const PILL =
  'flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] disabled:opacity-50';
export const Spin: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => <Loader2 className={`animate-spin motion-reduce:animate-none ${className}`} />;
export const compact = (n: number) => new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const clock = (s?: number | null) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '');

/** 盖在图上的圆环进度。没有确切百分比就只转圈。 */
export const Ring: React.FC<{ value: number | null; label: string }> = ({ value, label }) => (
  <svg viewBox="0 0 44 44" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value ?? undefined} className={`h-12 w-12 -rotate-90 ${value === null ? 'animate-spin motion-reduce:animate-none' : ''}`}>
    <circle cx="22" cy="22" r="18" fill="none" stroke="rgb(255 255 255 / 0.25)" strokeWidth="3.5" />
    <circle cx="22" cy="22" r="18" fill="none" stroke="var(--accent)" strokeWidth="3.5" strokeLinecap="round" pathLength={100} strokeDasharray={`${value ?? 25} 100`} />
  </svg>
);

/** 鼠标停上去就播的视频格子；平时只放一张封面。 */
export const HoverVideo: React.FC<{ assetId: string; className?: string }> = ({ assetId, className = '' }) => {
  const [on, setOn] = React.useState(false);
  return (
    <div onMouseEnter={() => setOn(true)} onMouseLeave={() => setOn(false)} className={`relative overflow-hidden bg-black ${className}`}>
      <img src={`/api/v1/assets/${assetId}/thumbnail`} alt="" loading="lazy" className="h-full w-full object-cover" />
      {on && <video autoPlay muted loop playsInline src={`/api/v1/assets/${assetId}/content`} className="absolute inset-0 h-full w-full object-cover" />}
    </div>
  );
};
