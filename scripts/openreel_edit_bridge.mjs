/**
 * NARRALUME Backend -> Upstream `@openreel/core` Single-Source Timeline Editing Bridge
 * ------------------------------------------------------------------------------------
 * Directly executes unmodified upstream `vendor/openreel-video/packages/core/src/editing/*`
 * primitives (`prepareClipSplit`, `planRippleDelete`, `applyTimelineToolEdits`) so Backend API
 * and AI Director produce 100% identical edit results to the Frontend OpenReel NLE core.
 *
 * Protocol: Reads JSON `{ command, tracks, fps, payload }` on stdin -> prints JSON `{ ok, engine, tracks }`.
 */
import fs from 'node:fs';
import { applyTimelineToolEdits } from '../vendor/openreel-video/packages/core/src/editing/timeline-tool-edit.ts';
import { planRemoveGaps, planRippleDelete } from '../vendor/openreel-video/packages/core/src/editing/ripple-delete.ts';
import { prepareClipSplit } from '../vendor/openreel-video/packages/core/src/editing/clip-fragments.ts';
import { planClipSpeedEdit } from '../vendor/openreel-video/packages/core/src/editing/clip-speed-edit.ts';

function toOpenReelProject(tracks, fps) {
  return {
    id: 'narralume-backend-or-bridge',
    name: 'NARRALUME',
    createdAt: 0,
    modifiedAt: 0,
    settings: { width: 1920, height: 1080, frameRate: fps, sampleRate: 48000, channels: 2 },
    mediaLibrary: { items: [] },
    timeline: {
      duration: 3600,
      markers: [],
      subtitles: [],
      tracks: tracks.map((t) => ({
        id: t.id,
        type: t.kind === 'audio' ? 'audio' : 'video',
        name: t.name || t.id,
        locked: Boolean(t.locked),
        muted: Boolean(t.muted),
        hidden: false,
        syncLock: false,
        transitions: [],
        clips: (t.clips || []).map((c) => {
          const startF = Number(c.timeline_start_frame || 0);
          const durF = Math.max(1, Number(c.timeline_duration_frames || 24));
          const srcF = Number(c.source_pts || 0);
          return {
            id: String(c.id),
            mediaId: String(c.asset_id || ''),
            trackId: String(t.id),
            startTime: startF / fps,
            duration: durF / fps,
            inPoint: srcF / fps,
            outPoint: (srcF + durF) / fps,
            effects: [],
            audioEffects: [],
            transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1 },
            volume: 1,
            keyframes: [],
          };
        }),
      })),
    },
  };
}

function fromOpenReelProject(orProj, originalTracks, fps, splitParentId = '') {
  const origById = new Map();
  for (const t of originalTracks) {
    for (const c of t.clips || []) origById.set(String(c.id), c);
  }
  return originalTracks.map((origTrack) => {
    const updated = orProj.timeline.tracks.find((ut) => ut.id === origTrack.id);
    if (!updated) return origTrack;
    const nextClips = (updated.clips || []).map((oc) => {
      const base = origById.get(String(oc.id));
      const startFrame = Math.max(0, Math.round(oc.startTime * fps));
      const durFrames = Math.max(1, Math.round(oc.duration * fps));
      const srcPts = Math.max(0, Math.round((oc.inPoint ?? 0) * fps));
      const speedPatch = typeof oc.speed === 'number' && Number.isFinite(oc.speed)
        ? { speed: { num: Math.round(oc.speed * 100), den: 100, rate: oc.speed, reverse: Boolean(base?.speed?.reverse) } }
        : {};
      if (base) {
        return { ...base, timeline_start_frame: startFrame, timeline_duration_frames: durFrames, source_pts: srcPts, ...speedPatch };
      }
      const parent = (splitParentId ? origById.get(String(splitParentId)) : null)
        || origById.get(String(oc.id).replace(/-b$/, ''))
        || (origTrack.clips || []).find((c) => String(c.asset_id || '') === String(oc.mediaId || ''));
      const parentSpeedPatch = typeof oc.speed === 'number' && Number.isFinite(oc.speed)
        ? { speed: { num: Math.round(oc.speed * 100), den: 100, rate: oc.speed, reverse: Boolean(parent?.speed?.reverse) } }
        : {};
      return {
        ...(parent || {}),
        id: String(oc.id),
        asset_id: String(oc.mediaId || parent?.asset_id || ''),
        timeline_start_frame: startFrame,
        timeline_duration_frames: durFrames,
        source_pts: srcPts,
        ...parentSpeedPatch,
      };
    });
    return { ...origTrack, clips: nextClips };
  });
}

const raw = fs.readFileSync(0, 'utf8');
const req = JSON.parse(raw || '{}');
const fps = Math.max(1, Number(req.fps || 24));
const tracks = Array.isArray(req.tracks) ? req.tracks : [];
const payload = req.payload || {};
const command = String(req.command || '');

let nextTracks = tracks;
if (command === 'split_clip') {
  const cid = String(payload.clip_id || '');
  const splitSec = Number(payload.split_frame ?? payload.frame ?? 0) / fps;
  const orProj = toOpenReelProject(tracks, fps);
  const plan = prepareClipSplit(orProj, cid, splitSec, `${cid}-b`);
  const nextProj = applyTimelineToolEdits(orProj, plan.edits);
  nextTracks = fromOpenReelProject(nextProj, tracks, fps, cid);
} else if (command === 'delete_clip') {
  const cid = String(payload.clip_id || '');
  const ripple = Boolean(payload.ripple);
  if (ripple) {
    const orProj = toOpenReelProject(tracks, fps);
    const plan = planRippleDelete(orProj, [cid], `ripple-${cid}`);
    const nextProj = applyTimelineToolEdits(orProj, plan.edits);
    nextTracks = fromOpenReelProject(nextProj, tracks, fps);
  } else {
    nextTracks = tracks.map((t) => (t.locked ? t : { ...t, clips: (t.clips || []).filter((c) => String(c.id) !== cid) }));
  }
} else if (command === 'retime_clip') {
  const cid = String(payload.clip_id || '');
  const rawSp = payload.speed ?? payload.rate ?? 1.0;
  const parsedSp = typeof rawSp === 'object' && rawSp !== null
    ? Number(rawSp.rate ?? (Number(rawSp.num || 1) / Math.max(1, Number(rawSp.den || 1))))
    : Number(rawSp);
  const rate = Math.max(0.25, Math.min(4.0, Number.isFinite(parsedSp) && parsedSp > 0 ? parsedSp : 1.0));
  const orProj = toOpenReelProject(tracks, fps);
  const plan = planClipSpeedEdit(orProj, [cid], { speed: rate }, { ripple: Boolean(payload.ripple) }, `speed-${cid}`);
  const nextProj = applyTimelineToolEdits(orProj, plan.edits);
  nextTracks = fromOpenReelProject(nextProj, tracks, fps);
} else if (command === 'remove_gaps') {
  const tid = String(payload.track_id || 'V1');
  const orProj = toOpenReelProject(tracks, fps);
  const plan = planRemoveGaps(orProj, tid, `gaps-${tid}`);
  const nextProj = applyTimelineToolEdits(orProj, plan.edits);
  nextTracks = fromOpenReelProject(nextProj, tracks, fps);
} else {
  process.stdout.write(JSON.stringify({ ok: false, engine: '@openreel/core', error: `unsupported_command:${command}` }));
  process.exit(1);
}

process.stdout.write(JSON.stringify({ ok: true, engine: '@openreel/core', tracks: nextTracks }));
