import React, { useRef, useState } from 'react';
import { Columns2, Pause, Play, SlidersHorizontal } from 'lucide-react';

interface BeforeAfterCompareProps {
  beforeUrl: string;
  afterUrl: string;
  beforeLabel?: string;
  afterLabel?: string;
  mediaType?: 'image' | 'video';
  className?: string;
}

/**
 * Interactive Split-Slider & Side-by-Side Before/After Comparator for Images & Synced Videos (A04-14, A05-23, A07-20, A21-17).
 */
export const BeforeAfterCompare: React.FC<BeforeAfterCompareProps> = ({
  beforeUrl,
  afterUrl,
  beforeLabel = '编辑前原件',
  afterLabel = '编辑后版本',
  mediaType = 'image',
  className = '',
}) => {
  const [splitPct, setSplitPct] = useState(50);
  const [mode, setMode] = useState<'slider' | 'side'>('slider');
  const [playing, setPlaying] = useState(false);
  const [timeS, setTimeS] = useState(0);
  const [durationS, setDurationS] = useState(5);
  const beforeVidRef = useRef<HTMLVideoElement | null>(null);
  const afterVidRef = useRef<HTMLVideoElement | null>(null);

  const togglePlay = () => {
    const a = beforeVidRef.current;
    const b = afterVidRef.current;
    if (!a || !b) return;
    if (playing) {
      a.pause();
      b.pause();
      setPlaying(false);
    } else {
      b.currentTime = a.currentTime;
      a.play().catch(() => {});
      b.play().catch(() => {});
      setPlaying(true);
    }
  };

  const seekBoth = (sec: number) => {
    setTimeS(sec);
    if (beforeVidRef.current) beforeVidRef.current.currentTime = sec;
    if (afterVidRef.current) afterVidRef.current.currentTime = sec;
  };

  return (
    <div data-testid="before-after-compare" className={`space-y-2.5 rounded-xl border border-white/12 bg-[#141518] p-3 text-white ${className}`}>
      <div className="flex items-center justify-between text-[11.5px] text-white/75">
        <span>
          {beforeLabel} vs {afterLabel}
        </span>
        <div className="flex items-center gap-1 rounded-full bg-white/10 p-0.5">
          <button
            type="button"
            onClick={() => setMode('slider')}
            className={`flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] transition-colors ${
              mode === 'slider' ? 'bg-white font-medium text-[#111318]' : 'text-white/70 hover:text-white'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>滑块对比</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('side')}
            className={`flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] transition-colors ${
              mode === 'side' ? 'bg-white font-medium text-[#111318]' : 'text-white/70 hover:text-white'
            }`}
          >
            <Columns2 className="h-3 w-3" />
            <span>并排对比</span>
          </button>
        </div>
      </div>

      {mode === 'slider' ? (
        <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg bg-black">
          {mediaType === 'video' ? (
            <>
              <video
                ref={beforeVidRef}
                src={beforeUrl}
                muted
                onLoadedMetadata={(e) => setDurationS(Math.max(0.5, e.currentTarget.duration || 5))}
                onTimeUpdate={(e) => setTimeS(e.currentTarget.currentTime)}
                className="absolute inset-0 h-full w-full object-contain"
              />
              <div style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }} className="absolute inset-0">
                <video ref={afterVidRef} src={afterUrl} muted className="h-full w-full object-contain" />
              </div>
            </>
          ) : (
            <>
              <img src={beforeUrl} alt={beforeLabel} className="absolute inset-0 h-full w-full object-contain" />
              <div style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }} className="absolute inset-0">
                <img src={afterUrl} alt={afterLabel} className="h-full w-full object-contain" />
              </div>
            </>
          )}
          <div style={{ left: `${splitPct}%` }} className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#2DD4BF] shadow-lg" />
          <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[10.5px] text-white">{beforeLabel}</span>
          <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[10.5px] text-white">{afterLabel}</span>
          <input
            type="range"
            min={0}
            max={100}
            value={splitPct}
            aria-label="编辑前后对比滑块"
            onChange={(e) => setSplitPct(Number(e.target.value))}
            className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
          />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {[
            { url: beforeUrl, lbl: beforeLabel, ref: beforeVidRef },
            { url: afterUrl, lbl: afterLabel, ref: afterVidRef },
          ].map((pane) => (
            <div key={pane.lbl} className="relative aspect-[16/9] overflow-hidden rounded-lg bg-black">
              {mediaType === 'video' ? (
                <video ref={pane.ref} src={pane.url} muted className="h-full w-full object-contain" />
              ) : (
                <img src={pane.url} alt={pane.lbl} className="h-full w-full object-contain" />
              )}
              <span className="absolute left-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[10.5px] text-white">{pane.lbl}</span>
            </div>
          ))}
        </div>
      )}

      {mediaType === 'video' && (
        <div className="flex items-center gap-2 text-[11px] text-white/75">
          <button
            type="button"
            onClick={togglePlay}
            className="flex h-6 w-6 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          </button>
          <input
            type="range"
            min={0}
            max={durationS}
            step={0.04}
            value={timeS}
            onChange={(e) => seekBoth(Number(e.target.value))}
            className="flex-1 accent-[#2DD4BF]"
          />
          <span className="timecode text-white/85">
            {timeS.toFixed(2)}s / {durationS.toFixed(2)}s
          </span>
        </div>
      )}
    </div>
  );
};
