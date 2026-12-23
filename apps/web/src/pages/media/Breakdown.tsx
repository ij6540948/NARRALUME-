import React, { useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Combine, Scissors } from 'lucide-react';

import { Frame } from '@/components/Frame';
import { Waveform } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { ReferenceVideo } from '@/lib/types';
import { PILL, Spin } from './ui';

/** 拆解分成哪几块看；文件名是拆解工具自己给的。 */
const PARTS = [
  ['shots', '镜头', ''],
  ['content', '讲了什么', 'content.md'],
  ['sound', '声音', 'sound.md'],
  ['rhythm', '节奏', 'rhythm.md'],
  ['packaging', '字幕花字', 'packaging.md'],
  ['cast', '人物场景', 'cast.md'],
  ['remake', '怎么重做', 'remake.md'],
] as const;

/** 拆解报告原文，去掉给程序看的开头和打不开的相对链接。 */
const Report: React.FC<{ assetId: string }> = ({ assetId }) => {
  const { data } = useQuery({ queryKey: ['report', assetId], queryFn: async () => (await fetch(`/api/v1/assets/${assetId}/content`)).text(), staleTime: Infinity });
  if (data === undefined) return <Spin />;
  return (
    <div className="report max-h-[46vh] overflow-y-auto pr-2 text-[13.5px] leading-relaxed text-[var(--text)]">
      <Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}>
        {data.replace(/^---[\s\S]*?\n---\n/, '')}
      </Markdown>
    </div>
  );
};

/** 播放器、按长短画出来的镜头条和各块拆解，三处跟着同一个时间走。 */
export const Breakdown: React.FC<{ item: ReferenceVideo }> = ({ item }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const video = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState(0);
  const [part, setPart] = useState<(typeof PARTS)[number][0]>('shots');
  const { data } = useQuery({ queryKey: ['analysis', item.id], queryFn: () => narralumeApi.referenceAnalysis(item.id) });
  if (!data) return <Spin />;
  const [num, den] = data.timebase.split('/').map(Number);
  const fps = num / den;
  const tick = Math.round(at * fps);
  const end = data.shots[data.shots.length - 1]?.end_tick ?? 1;
  const here = Math.max(0, data.shots.findIndex((s) => tick >= s.start_tick && tick < s.end_tick));
  const shot = data.shots[here];
  const note = data.evidence.find((e) => shot && e.start_tick <= shot.start_tick && shot.start_tick < e.end_tick);
  const seek = (t: number) => video.current && (video.current.currentTime = t / fps);
  const edit = async (command: 'split' | 'merge') => {
    try {
      await narralumeApi.editAnalysis(item.id, command, data.revision, { shot_id: shot.shot_id, tick });
      await cache.invalidateQueries({ queryKey: ['analysis', item.id] });
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const file = PARTS.find(([id]) => id === part)![2];
  return (
    <div className="space-y-4">
      <video ref={video} controls src={`/api/v1/assets/${item.asset_id}/content`} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)} className="max-h-[52vh] w-full rounded-2xl bg-black" />
      <div data-testid="shot-strip" className="relative flex h-[68px] gap-[3px] overflow-hidden rounded-xl">
        {data.shots.map((s, i) => (
          <button key={s.shot_id} type="button" aria-label={`第 ${i + 1} 个镜头，${((s.end_tick - s.start_tick) / fps).toFixed(1)} 秒`} aria-current={i === here} title={`第 ${i + 1} 个镜头，${((s.end_tick - s.start_tick) / fps).toFixed(1)} 秒`} onClick={() => seek(s.start_tick)} style={{ flexGrow: s.end_tick - s.start_tick }} className={`relative min-w-[6px] basis-0 overflow-hidden rounded-md ${i === here ? 'ring-2 ring-inset ring-[var(--accent)]' : 'opacity-65 hover:opacity-100'}`}>
            <Frame src={s.keyframe_asset_ids[0] && `/api/v1/assets/${s.keyframe_asset_ids[0]}/content`} alt="" empty="" className="h-full w-full object-cover" />
          </button>
        ))}
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-full" style={{ transform: `translateX(${Math.min(100, (tick / end) * 100)}%)` }}>
          <span className="block h-full w-[2px] bg-white" />
        </span>
      </div>
      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-[var(--border-subtle)]">
        {PARTS.filter(([, , f]) => !f || data.assets[f]).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={part === id} data-testid={`breakdown-${id}`} onClick={() => setPart(id)} className={`-mb-px whitespace-nowrap border-b-2 px-3 pb-2.5 pt-1 text-[13.5px] ${part === id ? 'border-[var(--accent)] font-medium text-[var(--text)]' : 'border-transparent text-[var(--muted)] hover:text-[var(--text)]'}`}>
            {label}
          </button>
        ))}
      </div>
      {part === 'shots' && shot && (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-[14px] font-medium text-[var(--text)]">
              第 {here + 1} 个镜头，共 {data.shots.length} 个
              <span className="timecode ml-3 text-[12.5px] font-normal text-[var(--muted)]">
                {(shot.start_tick / fps).toFixed(1)} 到 {(shot.end_tick / fps).toFixed(1)} 秒
              </span>
            </p>
            <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">
              {note?.text}
              {note?.confidence != null && note.confidence < 0.6 && '。这是推断，把握不大'}
            </p>
            <p className="pt-2 text-[13px] leading-relaxed text-[var(--muted)]">{data.summary}</p>
          </div>
          <div className="flex gap-2">
            <button type="button" title="在播放到的这一帧切成两个镜头" onClick={() => void edit('split')} className={PILL}>
              <Scissors className="h-3.5 w-3.5" />
              从这里切开
            </button>
            <button type="button" disabled={here >= data.shots.length - 1} title="和后面那个镜头合成一个" onClick={() => void edit('merge')} className={PILL}>
              <Combine className="h-3.5 w-3.5" />
              和下一个合并
            </button>
          </div>
        </div>
      )}
      {part === 'sound' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {(
            [
              ['vocals.wav', '人声'],
              ['music.wav', '配乐'],
            ] as const
          )
            .filter(([f]) => data.assets[f])
            .map(([f, label]) => (
              <figure key={f} className="space-y-2">
                <figcaption className="text-[12.5px] text-[var(--muted)]">单独听{label}</figcaption>
                <audio controls src={`/api/v1/assets/${data.assets[f]}/content`} className="h-9 w-full" />
                <div className="h-14">
                  <Waveform url={`/api/v1/assets/${data.assets[f]}/content`} color="#7f8fd8" label={label} />
                </div>
              </figure>
            ))}
        </div>
      )}
      {file && data.assets[file] && <Report assetId={data.assets[file]} />}
    </div>
  );
};
