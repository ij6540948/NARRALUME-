import React, { useState } from 'react';
import { ImgComparisonSlider } from '@img-comparison-slider/react';
import { useQuery } from '@tanstack/react-query';

import { narralumeApi } from '@/lib/api';
import { usePlatformOptions } from '@/lib/usePlatformOptions';

export interface Side {
  asset: string;
  url: string;
  video: boolean;
  label: string;
}

/** 两段视频并排合成的一段，用浏览器自带的播放条。 */
export const Beside: React.FC<{ left: string; right: string }> = ({ left, right }) => {
  const [broken, setBroken] = useState('');
  const { data } = usePlatformOptions();
  const url = narralumeApi.besideUrl(left, right);
  if (!data) return null;
  if (broken === url) return <p role="alert" className="text-[12.5px]">这两段合不到一起，有一段可能打不开。</p>;
  return <video key={url} src={url} controls muted loop playsInline aria-label="两段并排着放" onError={() => setBroken(url)} style={{ aspectRatio: data.beside_shape.join(' / ') }} className="block w-full rounded-xl bg-black object-contain" />;
};

/** 两版放一起比：两段视频左右并排，有图片的用滑杆。 */
export const Compare: React.FC<{ left: Side; right: Side; className?: string; children?: React.ReactNode }> = ({ left, right, className = 'max-w-[calc((100vh-470px)*16/9)]', children }) => {
  const side = (s: Side, slot: string) => (s.video ? <video slot={slot} src={s.url} controls muted loop playsInline className="block aspect-video w-full bg-black object-contain" /> : <img slot={slot} src={s.url} alt="" className="block aspect-video w-full bg-black object-contain" />);
  return (
    <div data-testid="compare" className="space-y-2">
      {left.video && right.video ? (
        <Beside left={left.asset} right={right.asset} />
      ) : (
        <ImgComparisonSlider className={`mx-auto block w-full overflow-hidden rounded-xl outline-none ${className}`}>
          {side(left, 'first')}
          {side(right, 'second')}
        </ImgComparisonSlider>
      )}
      <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
        <span>左边：{left.label}</span>
        <span className="flex gap-2">{children}</span>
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
