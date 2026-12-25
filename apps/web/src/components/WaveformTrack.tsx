import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import TimelinePlugin from 'wavesurfer.js/dist/plugins/timeline.esm.js';

import { formatSeconds } from '@/lib/time';
import { useStudioStore } from '@/store/useStudioStore';

function readThemeColor(token: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return val || fallback;
}

/** Coordinate interactive waveform playback so only one clip plays at a time. */
let activeWaveSurfer: WaveSurfer | null = null;

function claimPlayback(ws: WaveSurfer): void {
  if (activeWaveSurfer && activeWaveSurfer !== ws) {
    try {
      activeWaveSurfer.pause();
    } catch {
      // Ignore already-destroyed instance.
    }
  }
  activeWaveSurfer = ws;
}

export interface WaveformHandle {
  play: () => void;
  pause: () => void;
  seekToTime: (seconds: number) => void;
  playRange: (from: number, to: number) => void;
}

export interface WaveformProps {
  url: string;
  color?: string;
  progressColor?: string;
  label: string;
  height?: number;
  compact?: boolean;
  showControls?: boolean;
  showTime?: boolean;
  showTimeline?: boolean;
  region?: [number, number] | null;
  regionBounds?: { least: number; most: number };
  onRegionChange?: (next: [number, number]) => void;
  onReady?: (duration: number) => void;
  className?: string;
  waveRef?: React.Ref<WaveformHandle>;
}

/**
 * Full interactive audio waveform powered by WaveSurfer v7 (click/drag seek,
 * playhead cursor, play/pause, duration readout, optional Regions + Timeline plugins).
 */
export const Waveform: React.FC<WaveformProps> = ({
  url,
  color,
  progressColor,
  label,
  height,
  compact = false,
  showControls = true,
  showTime = !compact,
  showTimeline = false,
  region = null,
  regionBounds,
  onRegionChange,
  onReady,
  className = '',
  waveRef,
}) => {
  const theme = useStudioStore((s) => s.theme);
  const containerRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsPluginRef = useRef<RegionsPlugin | null>(null);
  const activeRegionRef = useRef<Region | null>(null);
  const stopAtRef = useRef<number | null>(null);
  const regionCbRef = useRef(onRegionChange);
  const readyCbRef = useRef(onReady);
  const regionPropRef = useRef(region);
  const regionBoundsRef = useRef(regionBounds);
  regionCbRef.current = onRegionChange;
  readyCbRef.current = onReady;
  regionPropRef.current = region;
  regionBoundsRef.current = regionBounds;

  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);

  const resolvedHeight = height ?? (compact ? 28 : 44);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    setFailed(false);
    setPlaying(false);
    setCurrent(0);
    setDuration(0);

    const plugins = [];
    const useRegions = regionPropRef.current !== null || Boolean(regionCbRef.current);
    const regions = useRegions ? RegionsPlugin.create() : null;
    if (regions) plugins.push(regions);
    if (showTimeline && timelineRef.current) {
      plugins.push(
        TimelinePlugin.create({
          container: timelineRef.current,
          height: 18,
          style: { fontSize: '10px', color: 'var(--muted)' },
        }),
      );
    }

    const resolvedWaveColor = color ?? readThemeColor('--muted', '#A1A4AE');
    const resolvedProgressColor = progressColor ?? readThemeColor('--accent', '#EB785B');
    const resolvedRegionColor = readThemeColor('--accent-ring', 'rgba(235, 120, 91, 0.28)');

    const ws = WaveSurfer.create({
      container,
      height: resolvedHeight,
      waveColor: resolvedWaveColor,
      progressColor: resolvedProgressColor,
      cursorColor: resolvedProgressColor,
      cursorWidth: 2,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      interact: true,
      dragToSeek: true,
      normalize: true,
      url,
      plugins,
    });
    wsRef.current = ws;
    regionsPluginRef.current = regions;

    ws.on('ready', (dur) => {
      setDuration(dur);
      readyCbRef.current?.(dur);
      const initRegion = regionPropRef.current;
      if (regions && initRegion && dur > 0) {
        const bounds = regionBoundsRef.current;
        const start = Math.max(0, Math.min(dur, initRegion[0]));
        const end = Math.max(start, Math.min(dur, initRegion[1]));
        activeRegionRef.current = regions.addRegion({
          id: 'selection',
          start,
          end,
          drag: true,
          resize: true,
          minLength: bounds?.least,
          maxLength: bounds?.most,
          color: resolvedRegionColor,
        });
      }
    });

    ws.on('play', () => {
      claimPlayback(ws);
      setPlaying(true);
    });
    ws.on('pause', () => {
      stopAtRef.current = null;
      setPlaying(false);
    });
    ws.on('finish', () => {
      stopAtRef.current = null;
      setPlaying(false);
    });
    ws.on('timeupdate', (t) => {
      setCurrent(t);
      if (stopAtRef.current !== null && t >= stopAtRef.current) {
        stopAtRef.current = null;
        ws.pause();
      }
    });
    ws.on('error', () => setFailed(true));

    if (regions) {
      regions.on('region-updated', (reg) => {
        const next: [number, number] = [Number(reg.start.toFixed(1)), Number(reg.end.toFixed(1))];
        regionCbRef.current?.(next);
      });
    }

    return () => {
      if (activeWaveSurfer === ws) activeWaveSurfer = null;
      wsRef.current = null;
      regionsPluginRef.current = null;
      activeRegionRef.current = null;
      ws.destroy();
    };
  }, [url, color, progressColor, resolvedHeight, showTimeline, theme]);

  useEffect(() => {
    const reg = activeRegionRef.current;
    if (!reg || !region) return;
    if (Math.abs(reg.start - region[0]) > 0.05 || Math.abs(reg.end - region[1]) > 0.05) {
      reg.setOptions({ start: region[0], end: region[1] });
    }
  }, [region]);

  useImperativeHandle(
    waveRef,
    () => ({
      play: () => {
        const ws = wsRef.current;
        if (ws) void ws.play();
      },
      pause: () => wsRef.current?.pause(),
      seekToTime: (seconds: number) => {
        const ws = wsRef.current;
        if (!ws) return;
        ws.pause();
        ws.setTime(Math.max(0, seconds));
      },
      playRange: (from: number, to: number) => {
        const ws = wsRef.current;
        if (!ws) return;
        stopAtRef.current = to;
        if (activeRegionRef.current) {
          activeRegionRef.current.setOptions({ start: from, end: to });
          void activeRegionRef.current.play(true);
        } else {
          ws.setTime(Math.max(0, from));
          void ws.play();
        }
      },
    }),
    [],
  );

  const togglePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    const ws = wsRef.current;
    if (!ws) return;
    if (ws.isPlaying()) {
      ws.pause();
    } else {
      claimPlayback(ws);
      void ws.play();
    }
  };

  if (failed) {
    return <span className="px-2 text-[11.5px] text-[var(--muted)]">{label}：音频加载失败</span>;
  }

  return (
    <div
      data-testid="waveform-player"
      onClick={(e) => e.stopPropagation()}
      className={`flex w-full min-w-0 items-center gap-2.5 ${className}`}
    >
      {showControls && (
        <button
          type="button"
          aria-label={playing ? `暂停 ${label}` : `播放 ${label}`}
          onClick={togglePlay}
          className={`btn-iris flex shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${compact ? 'h-7 w-7' : 'h-8 w-8'}`}
        >
          {playing ? <Pause className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} /> : <Play className={`ml-0.5 ${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'}`} />}
        </button>
      )}
      <div className="min-w-0 flex-1">
        <div ref={containerRef} aria-label={`${label}的波形`} className="w-full cursor-pointer" />
        {showTimeline && <div ref={timelineRef} className="mt-0.5 w-full" />}
      </div>
      {showTime && duration > 0 && (
        <span className="timecode shrink-0 tabular-nums text-[11.5px] text-[var(--muted)]">
          {formatSeconds(current)} / {formatSeconds(duration)}
        </span>
      )}
    </div>
  );
};
