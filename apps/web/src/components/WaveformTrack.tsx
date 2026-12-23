import React, { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';

interface WaveformTrackProps {
  color: string;
  progressColor: string;
  audioUrl?: string;
  seed?: number;
  height?: number;
  muted?: boolean;
}

/**
 * Real WaveSurfer.js audio waveform strip for A1 Dialogue & A2 Music tracks.
 * Loads real media URLs directly through WaveSurfer v7 when an audio asset exists;
 * displays an honest awaiting-audio state instead of fabricating fake peaks when offline.
 */
export const WaveformTrack: React.FC<WaveformTrackProps> = ({
  color,
  progressColor,
  audioUrl,
  height = 38,
  muted = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loadErr, setLoadErr] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !audioUrl) return;
    setLoadErr(false);

    const ws = WaveSurfer.create({
      container: el,
      height,
      waveColor: color,
      progressColor,
      cursorWidth: 1,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      interact: true,
      url: audioUrl,
    });
    ws.on('error', () => setLoadErr(true));

    return () => {
      ws.destroy();
    };
  }, [audioUrl, color, progressColor, height]);

  if (!audioUrl || loadErr) {
    return (
      <div
        style={{ height }}
        className={`flex w-full items-center justify-between rounded-md border border-dashed border-[var(--border-subtle)] bg-[var(--surface-2)]/40 px-3 text-[11px] text-[var(--muted)] ${muted ? 'opacity-30' : 'opacity-90'}`}
      >
        <span>{loadErr ? '音频解码失败，请重新上传标准 WAV/MP3' : '待上传或由 3050 辅助机生成真实音轨（WaveSurfer 已就绪）'}</span>
        <span className="h-[2px] w-24 rounded-full bg-[var(--border-subtle)]" />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`w-full overflow-hidden rounded-md transition-opacity ${muted ? 'opacity-30' : 'opacity-95'}`}
    />
  );
};
