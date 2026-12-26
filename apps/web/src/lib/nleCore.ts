/**
 * Real Locked High-Star OSS NLE Core Bridge
 * -----------------------------------------
 * Directly invokes editing primitives from locked upstream `vendor/openreel-video/packages/core`
 * (`@openreel/core`, MIT) and frame-accurate browser demux/probe via `mediabunny` (`Input`, `UrlSource`, `ALL_FORMATS`).
 */
import { applyTimelineToolEdits } from '@openreel/core/editing/timeline-tool-edit';
import { planRemoveGaps, planRippleDelete } from '@openreel/core/editing/ripple-delete';
import { prepareClipSplit } from '@openreel/core/editing/clip-fragments';
import { planClipSpeedEdit } from '@openreel/core/editing/clip-speed-edit';
import { zoomAtPoint, type ViewState } from '@openreel/core/editing/timeline-view';
import type { Project as OpenReelProject } from '@openreel/core/types';
import { ALL_FORMATS, BlobSource, Input, UrlSource } from 'mediabunny';

import type { TimelineClip, TimelineTrack } from './types';

export const NLE_ENGINES = {
  openreelCore: true,
  mediabunnyInputFormats: ALL_FORMATS.length,
};

export interface MediabunnyProbeResult {
  engine: 'mediabunny';
  duration_s: number | null;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  sample_rate: number | null;
  channels: number | null;
}

/**
 * Real frame-accurate in-browser media probing via `mediabunny` (`Input` + `UrlSource` / `BlobSource`).
 */
export async function probeMediaWithMediabunny(source: string | Blob): Promise<MediabunnyProbeResult | null> {
  const input = new Input({
    formats: ALL_FORMATS,
    source: typeof source === 'string' ? new UrlSource(source) : new BlobSource(source),
  });
  try {
    const duration = await input.computeDuration().catch(() => null);
    const vTrack = await input.getPrimaryVideoTrack().catch(() => null);
    const aTrack = await input.getPrimaryAudioTrack().catch(() => null);
    return {
      engine: 'mediabunny',
      duration_s: typeof duration === 'number' && Number.isFinite(duration) ? Number(duration.toFixed(3)) : null,
      width: vTrack ? vTrack.displayWidth : null,
      height: vTrack ? vTrack.displayHeight : null,
      video_codec: vTrack ? String(vTrack.codec || '') : null,
      audio_codec: aTrack ? String(aTrack.codec || '') : null,
      sample_rate: aTrack ? aTrack.sampleRate : null,
      channels: aTrack ? aTrack.numberOfChannels : null,
    };
  } catch {
    return null;
  } finally {
    input.dispose();
  }
}

function toOpenReelProject(tracks: TimelineTrack[], fps: number): OpenReelProject {
  return {
    id: 'narralume-or-bridge',
    name: 'NARRALUME',
    createdAt: 0,
    modifiedAt: 0,
    settings: { width: 1920, height: 1080, frameRate: fps, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items: [] },
    timeline: {
      duration: 600,
      markers: [],
      subtitles: [],
      tracks: tracks.map((t) => ({
        id: t.id,
        type: t.kind === 'audio' ? 'audio' : 'video',
        name: t.name,
        locked: t.locked,
        muted: t.muted,
        hidden: false,
        syncLock: false,
        transitions: [],
        clips: t.clips.map((c) => ({
          id: c.id,
          mediaId: c.asset_id,
          trackId: t.id,
          startTime: c.timeline_start_frame / fps,
          duration: c.timeline_duration_frames / fps,
          inPoint: c.source_pts / fps,
          outPoint: (c.source_pts + c.timeline_duration_frames) / fps,
          effects: [],
          audioEffects: [],
          transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1 },
          volume: 1,
          keyframes: [],
        })),
      })),
    },
  } as unknown as OpenReelProject;
}

function fromOpenReelProject(orProj: OpenReelProject, originalTracks: TimelineTrack[], fps: number): TimelineTrack[] {
  const origClipMap = new Map<string, TimelineClip>();
  for (const t of originalTracks) {
    for (const c of t.clips) origClipMap.set(c.id, c);
  }
  return originalTracks.map((origTrack) => {
    const updatedTrack = orProj.timeline.tracks.find((ut) => ut.id === origTrack.id);
    if (!updatedTrack) return origTrack;
    const nextClips: TimelineClip[] = updatedTrack.clips.map((oc) => {
      const base = origClipMap.get(oc.id);
      const startFrame = Math.max(0, Math.round(oc.startTime * fps));
      const durFrames = Math.max(1, Math.round(oc.duration * fps));
      const srcPts = Math.max(0, Math.round((oc.inPoint ?? 0) * fps));
      const ocSpeed = (oc as unknown as { speed?: number }).speed;
      if (base) {
        return {
          ...base,
          timeline_start_frame: startFrame,
          timeline_duration_frames: durFrames,
          source_pts: srcPts,
          ...(typeof ocSpeed === 'number' && Number.isFinite(ocSpeed)
            ? { speed: { num: Math.max(1, Math.round(ocSpeed * 100)), den: 100, reverse: base.speed?.reverse } }
            : {}),
        };
      }
      const fallbackMeta =
        origTrack.clips.find(
          (c) =>
            c.asset_id === oc.mediaId &&
            startFrame >= c.timeline_start_frame &&
            startFrame <= c.timeline_start_frame + c.timeline_duration_frames,
        ) ?? origTrack.clips.find((c) => c.asset_id === oc.mediaId);
      const fallbackColorConfig = (fallbackMeta as (TimelineClip & { color_config?: Record<string, unknown> }) | undefined)?.color_config;
      const splitClip: TimelineClip & { color_config?: Record<string, unknown> } = {
        id: oc.id,
        ...(fallbackMeta?.shot_id !== undefined ? { shot_id: fallbackMeta.shot_id } : {}),
        asset_id: oc.mediaId,
        label: fallbackMeta ? `${fallbackMeta.label} (拆分)` : oc.id,
        ...(fallbackMeta?.text !== undefined ? { text: fallbackMeta.text } : {}),
        timeline_start_frame: startFrame,
        timeline_duration_frames: durFrames,
        source_pts: srcPts,
        ...(fallbackMeta?.transform !== undefined ? { transform: { ...fallbackMeta.transform } } : {}),
        ...(fallbackMeta?.speed !== undefined ? { speed: { ...fallbackMeta.speed } } : {}),
        ...(fallbackMeta?.gain !== undefined ? { gain: fallbackMeta.gain } : {}),
        ...(fallbackMeta?.fade_in_s !== undefined ? { fade_in_s: fallbackMeta.fade_in_s } : {}),
        ...(fallbackMeta?.fade_out_s !== undefined ? { fade_out_s: fallbackMeta.fade_out_s } : {}),
        ...(fallbackMeta?.pip !== undefined ? { pip: { ...fallbackMeta.pip } } : {}),
        ...(fallbackColorConfig !== undefined ? { color_config: { ...fallbackColorConfig } } : {}),
        effects: fallbackMeta?.effects ? [...fallbackMeta.effects] : [],
        transitions: [],
        keyframes: [],
        preview_url: fallbackMeta?.preview_url,
      };
      return splitClip;
    });
    return { ...origTrack, clips: nextClips };
  });
}

export function splitTrackClipWithOpenReel(tracks: TimelineTrack[], clipId: string, playheadFrame: number, fps = 24): TimelineTrack[] {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  const splitSec = playheadFrame / safeFps;
  try {
    const orProj = toOpenReelProject(tracks, safeFps);
    const plan = prepareClipSplit(orProj, clipId, splitSec, `split-${Date.now()}`);
    const nextProj = applyTimelineToolEdits(orProj, plan.edits);
    return fromOpenReelProject(nextProj, tracks, safeFps);
  } catch {
    return tracks;
  }
}

export function deleteTrackClipWithOpenReel(tracks: TimelineTrack[], clipId: string, ripple: boolean, fps = 24): TimelineTrack[] {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  if (!ripple) {
    return tracks.map((t) => (t.locked ? t : { ...t, clips: t.clips.filter((c) => c.id !== clipId) }));
  }
  try {
    const orProj = toOpenReelProject(tracks, safeFps);
    const plan = planRippleDelete(orProj, [clipId], `ripple-${Date.now()}`);
    const nextProj = applyTimelineToolEdits(orProj, plan.edits);
    return fromOpenReelProject(nextProj, tracks, safeFps);
  } catch {
    return tracks.map((t) => (t.locked ? t : { ...t, clips: t.clips.filter((c) => c.id !== clipId) }));
  }
}

export function removeTrackGapsWithOpenReel(tracks: TimelineTrack[], trackId: string, fps = 24): TimelineTrack[] {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  try {
    const orProj = toOpenReelProject(tracks, safeFps);
    const plan = planRemoveGaps(orProj, trackId, `remove-gaps-${Date.now()}`);
    const nextProj = applyTimelineToolEdits(orProj, plan.edits);
    return fromOpenReelProject(nextProj, tracks, safeFps);
  } catch {
    return tracks;
  }
}

export function retimeClipWithOpenReel(tracks: TimelineTrack[], clipId: string, speedRate: number, fps = 24): TimelineTrack[] {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  try {
    const orProj = toOpenReelProject(tracks, safeFps);
    const plan = planClipSpeedEdit(orProj, [clipId], { speed: speedRate }, { ripple: false }, `speed-${Date.now()}`);
    const nextProj = applyTimelineToolEdits(orProj, plan.edits);
    return fromOpenReelProject(nextProj, tracks, safeFps);
  } catch {
    return tracks;
  }
}

export function computeTimelineZoom(currentZoom: number, factor: number): number {
  const view: ViewState = { pixelsPerSecond: currentZoom, scrollX: 0 };
  const next = zoomAtPoint(view, 0, factor, { min: 14, max: 160 });
  return Math.round(next.pixelsPerSecond);
}

export function formatTimecode(frame: number, fps = 24): string {
  const safe = Math.max(0, Math.floor(frame));
  const f = safe % fps;
  const totalSec = Math.floor(safe / fps);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}

export function formatShortDuration(frames: number, fps = 24): string {
  const totalSec = Math.max(0, Math.round(frames / fps));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
