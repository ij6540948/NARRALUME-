import React, { useRef, useState } from 'react';
import { ImgComparisonSlider } from '@img-comparison-slider/react';
import { useQuery } from '@tanstack/react-query';

import { narralumeApi } from '@/lib/api';

const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40';

export interface Side {
  url: string;
  video: boolean;
  label: string;
}

/** 滑杆两边各放一版：图片直接比，视频两边同时放、对着同一刻。 */
export const Compare: React.FC<{ left: Side; right: Side; className?: string; children?: React.ReactNode }> = ({ left, right, className = 'max-w-[calc((100vh-470px)*16/9)]', children }) => {
  const first = useRef<HTMLVideoElement>(null);
  const second = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const sync = () => {
    if (first.current && second.current && Math.abs(first.current.currentTime - second.current.currentTime) > 0.08) second.current.currentTime = first.current.currentTime;
  };
  const toggle = () => {
    for (const v of [first.current, second.current]) if (v) void (playing ? v.pause() : v.play());
    setPlaying(!playing);
  };
  const side = (s: Side, slot: string, ref: React.RefObject<HTMLVideoElement | null>) =>
    s.video ? <video ref={ref} slot={slot} src={s.url} muted loop playsInline onTimeUpdate={sync} className="block aspect-video w-full bg-black object-contain" /> : <img slot={slot} src={s.url} alt="" className="block aspect-video w-full bg-black object-contain" />;
  return (
    <div data-testid="compare" className="space-y-2">
      <ImgComparisonSlider className={`mx-auto block w-full overflow-hidden rounded-xl outline-none ${className}`}>
        {side(left, 'first', first)}
        {side(right, 'second', second)}
      </ImgComparisonSlider>
      <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
        <span>左边：{left.label}</span>
        <span className="flex gap-2">
          {(left.video || right.video) && (
            <button type="button" onClick={toggle} className={PILL}>
              {playing ? '停' : '两边一起放'}
            </button>
          )}
          {children}
        </span>
        <span>右边：{right.label}</span>
      </div>
    </div>
  );
};

/** 两份是怎么做的，只列不一样的地方。 */
export const Differences: React.FC<{ left: string; right: string }> = ({ left, right }) => {
  const how = (id: string) => ({ queryKey: ['how', id], queryFn: () => narralumeApi.howMade(id), enabled: Boolean(id) });
  const [a, b] = [useQuery(how(left)), useQuery(how(right))];
  const error = a.error ?? b.error;
  if (error) return <p role="alert" className="text-[12.5px]">{(error as Error).message}</p>;
  if (!a.data || !b.data) return null;
  const of = (rows: Array<{ name: string; value: string }>, name: string) => rows.find((r) => r.name === name)?.value ?? '没有';
  const names = [...new Set([...a.data.rows, ...b.data.rows].map((r) => r.name))].filter((n) => of(a.data.rows, n) !== of(b.data.rows, n));
  if (names.length === 0) return <p className="text-[12.5px] text-[var(--muted)]">两份的做法完全一样。</p>;
  return (
    <table data-testid="differences" className="w-full table-fixed text-left text-[12.5px]">
      <thead className="text-[var(--muted)]">
        <tr>
          <th className="w-[130px] py-1.5 font-normal">哪里不一样</th>
          <th className="py-1.5 pr-4 font-normal">左边</th>
          <th className="py-1.5 font-normal">右边</th>
        </tr>
      </thead>
      <tbody>
        {names.map((n) => (
          <tr key={n} className="border-t border-[var(--border-subtle)] align-top">
            <td className="break-words py-1.5 pr-3 text-[var(--muted)]">{n}</td>
            <td className="break-words py-1.5 pr-4">{of(a.data.rows, n)}</td>
            <td className="break-words py-1.5">{of(b.data.rows, n)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};
