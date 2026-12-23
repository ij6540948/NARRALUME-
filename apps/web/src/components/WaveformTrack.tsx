import React, { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';

/** 一段声音的真实波形，由 WaveSurfer 从素材算出来。 */
export const Waveform: React.FC<{ url: string; color: string; label: string }> = ({ url, color, label }) => {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    const ws = WaveSurfer.create({ container: box.current, height: 'auto', waveColor: color, progressColor: color, cursorWidth: 0, barWidth: 2, barGap: 1, interact: false, url });
    ws.on('error', () => setFailed(true));
    return () => ws.destroy();
  }, [url, color]);
  return failed ? <span className="px-2 text-[11px] text-white/80">{label}：波形读不出来</span> : <div ref={box} aria-label={`${label}的波形`} className="h-full w-full" />;
};
