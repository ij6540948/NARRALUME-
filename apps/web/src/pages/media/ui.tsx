import React, { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Loader2 } from 'lucide-react';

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
  const [on, setOn] = useState(false);
  return (
    <div onMouseEnter={() => setOn(true)} onMouseLeave={() => setOn(false)} className={`relative overflow-hidden bg-black ${className}`}>
      <img src={`/api/v1/assets/${assetId}/thumbnail`} alt="" loading="lazy" className="h-full w-full object-cover" />
      {on && <video autoPlay muted loop playsInline src={`/api/v1/assets/${assetId}/content`} className="absolute inset-0 h-full w-full object-cover" />}
    </div>
  );
};

/** 小圆角选项：平时只显示选了什么，点开才挑。 */
export const Choice: React.FC<{ label: string; value: string; children: (close: () => void) => React.ReactNode; wide?: boolean }> = ({ label, value, children, wide }) => {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className={PILL} aria-label={`${label}：${value}`}>
        <span className="text-[var(--muted)]">{label}</span>
        {value}
        <ChevronDown className="h-3 w-3 text-[var(--muted)]" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={8} collisionPadding={16} className={`z-[70] max-h-[60vh] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 text-[var(--text)] shadow-2xl ${wide ? 'w-[340px]' : 'w-[230px]'}`}>
          {children(() => setOpen(false))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};
/** 选数量：常用的点一下，要很多就直接填。 */
export const Amount: React.FC<{ label: string; unit: string; value: number; max: number; onPick: (n: number) => void }> = ({ label, unit, value, max, onPick }) => (
  <Choice label={label} value={`${value} ${unit}`}>
    {(close) => (
      <>
        {[1, 2, 3, 4, 6, 8, 12, 20].filter((n) => n <= max).map((n) => (
          <Option key={n} on={n === value} onClick={() => (onPick(n), close())}>
            {n} {unit}
          </Option>
        ))}
        <form
          className="mt-1 space-y-2 border-t border-[var(--border-subtle)] px-3 pb-1 pt-2.5 text-[13px]"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onPick(Number(new FormData(e.currentTarget).get('n')));
            close();
          }}
        >
          <span className="block text-[12.5px] text-[var(--muted)]">自己填，最多 {max} {unit}</span>
          <span className="flex items-center justify-between gap-2">
            <input name="n" type="number" required min={1} max={max} defaultValue={value} aria-label={`${label}，自己填`} className="h-8 w-24 rounded-lg border border-[var(--border)] bg-transparent px-2 tabular-nums" />
            <button type="submit" className="px-2 py-1 text-[var(--accent)]">用这个</button>
          </span>
        </form>
      </>
    )}
  </Choice>
);
export const Option: React.FC<{ on: boolean; onClick: () => void; disabled?: boolean; children: React.ReactNode; hint?: string }> = ({ on, onClick, disabled, children, hint }) => (
  <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick} className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] hover:bg-[var(--accent-soft)] disabled:opacity-45">
    <span className="min-w-0">
      <span className="flex items-center gap-2.5">{children}</span>
      {hint && <span className="mt-0.5 block text-[12px] text-[var(--muted)]">{hint}</span>}
    </span>
    {on && <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" />}
  </button>
);
