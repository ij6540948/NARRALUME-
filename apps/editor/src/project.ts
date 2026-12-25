/** 叙光时间线和 OpenReel 工程之间的对应。时间线怎么剪、怎么播、怎么导出都由 OpenReel 完成。 */
import { markerColorFromName } from '@openreel/core';
import type { Clip, Marker, MediaItem, Project, Track } from '@openreel/core/types';
import type { AssetRecord, ProjectRecord, TimelineClip, TimelineState, TimelineTrack } from '../../web/src/lib/types';

/** 存在时间线里的剪辑工程。base 是当时的轨道，用来认出别的做法后来改过什么。 */
export interface EditorDocument {
  project: Project;
  assets: Record<string, string>;
  base: TimelineTrack[];
}
export interface Source {
  project: ProjectRecord;
  timeline: TimelineState & { editor?: EditorDocument };
  assets: Map<string, AssetRecord>;
  size: { width: number; height: number };
  subtitleSafe?: number;
  /** Prefer low-latency intra-frame proxy streams in interactive editing; always false in headless master renders. */
  preferProxy?: boolean;
}

const fpsOf = (t: TimelineState) => t.fps.num / t.fps.den;
const gain = (db = 0) => 10 ** (db / 20);
/** 说话时音乐让路，用剪辑器自带的那一套；数值同 config/sound.json。 */
const DUCK = { enabled: true, amountDb: 10, attackMs: 300, releaseMs: 300, holdMs: 900 };
const decibel = (g: number) => (g > 0 ? 20 * Math.log10(g) : -60);

/** 还没有画面的镜头：在剪辑器里是一段“素材待补”，长度和位置照样能调，画面做好后自动换上。 */
const PENDING = 'shot:';
/** 分镜板上分的章，在剪辑器里就是它自带的章节标记。 */
const CHAPTER = 'chapter:';
const mediaIdOf = (c: TimelineClip) => c.asset_id ?? `${PENDING}${c.shot_id ?? c.id}`;
const pending = (c: TimelineClip, fps: number, size: Source['size']): MediaItem => ({
  id: mediaIdOf(c),
  name: `${c.label}（还没有画面）`,
  type: 'video',
  fileHandle: null,
  blob: null,
  thumbnailUrl: null,
  waveformData: null,
  isPlaceholder: true,
  metadata: { duration: c.timeline_duration_frames / fps, ...size, frameRate: fps, codec: '', sampleRate: 0, channels: 0, fileSize: 0, hasVideo: true, hasAudio: false },
});

function toClip(c: TimelineClip, trackId: string, s: Source, existing?: Clip): Clip {
  const fps = fpsOf(s.timeline);
  const speed = c.speed ? c.speed.num / c.speed.den : 1;
  const inPoint = (c.source_pts ?? 0) / fps;
  const duration = c.timeline_duration_frames / fps;
  const t = c.transform;
  const fallbackEffects = Array.isArray(c.effects) && c.effects.length > 0 ? (c.effects as unknown as Clip['effects']) : [];
  return {
    id: c.id,
    mediaId: mediaIdOf(c),
    trackId,
    startTime: c.timeline_start_frame / fps,
    duration,
    inPoint,
    outPoint: inPoint + duration * speed,
    speed,
    reversed: c.speed?.reverse,
    effects: existing?.effects?.length ? existing.effects : fallbackEffects,
    audioEffects: existing?.audioEffects?.length ? existing.audioEffects : [],
    transform: {
      position: { x: (t?.x ?? 0) * s.size.width, y: (t?.y ?? 0) * s.size.height },
      scale: { x: t?.scale ?? 1, y: t?.scale ?? 1 },
      rotation: t?.rotation ?? 0,
      anchor: { x: 0.5, y: 0.5 },
      opacity: 1,
      fitMode: t?.fill ? 'cover' : 'contain',
      crop: t?.crop && { x: t.crop.left, y: t.crop.top, width: 1 - t.crop.left - t.crop.right, height: 1 - t.crop.top - t.crop.bottom },
    },
    volume: gain(c.volume_db),
    ...(c.duck ? { metadata: { ...existing?.metadata, liveDucking: DUCK } } : existing?.metadata ? { metadata: existing.metadata } : {}),
    fade: c.fade_in || c.fade_out ? { fadeIn: (c.fade_in ?? 0) / fps, fadeOut: (c.fade_out ?? 0) / fps } : undefined,
    keyframes: Array.isArray(c.keyframes) ? (c.keyframes as unknown as Clip['keyframes']) : (existing?.keyframes ?? []),
  };
}

export const isMedia = (a: AssetRecord) => /^(video|audio|image)\//.test(a.mime);

/** Always returns the canonical original media content URL so originalUrl is never overwritten by a proxy. */
export const originalUrlOf = (a: AssetRecord): string => `/api/v1/assets/${a.id}/content`;

/** Resolve backend proxy fetch URL for OpenReel native previewProxyCache hydration (A29-07). */
export function proxyUrlOf(a: AssetRecord): string | null {
  if (!a.mime.startsWith('video/')) return null;
  if (a.proxy_url) return a.proxy_url;
  if (a.proxy_ids && a.proxy_ids.length > 0) return `/api/v1/assets/${a.proxy_ids[0]}/content`;
  return null;
}

export function toMedia(a: AssetRecord, fps: number): MediaItem {
  const { video, audio, duration_s } = a.media_info;
  const type = a.mime.startsWith('audio/') ? 'audio' : a.mime.startsWith('video/') ? 'video' : 'image';
  return {
    id: a.id,
    name: a.original_name,
    type,
    fileHandle: null,
    blob: null,
    originalUrl: originalUrlOf(a),
    thumbnailUrl: type === 'audio' ? null : `/api/v1/assets/${a.id}/thumbnail`,
    waveformData: null,
    metadata: { duration: duration_s ?? 0, width: video?.width ?? 0, height: video?.height ?? 0, frameRate: fps, codec: '', sampleRate: audio?.sample_rate ?? 0, channels: audio?.channels ?? 0, fileSize: a.size, hasVideo: type !== 'audio', hasAudio: Boolean(audio) },
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const cuesOf = (t: TimelineState) => t.tracks.filter((x) => x.kind === 'subtitle').flatMap((x) => x.clips);

/** 打开工程：剪过就接着上次的，中间被别的做法换过的镜头、加减过的片段跟着更新，其余效果原样保留。 */
export function open(s: Source): Project {
  const { timeline, size } = s;
  const fps = fpsOf(timeline);
  const saved = timeline.editor;
  const base = new Map(saved?.base.flatMap((t) => t.clips.map((c) => [c.id, c])));
  const tracks = timeline.tracks
    .filter((t) => t.kind !== 'subtitle')
    .map((t) => {
      const old = saved?.project.timeline.tracks.find((x) => x.id === t.id);
      const before = new Map(old?.clips.map((c) => [c.id, c]));
      const clips = t.clips.map((c) => {
          const was = before.get(c.id);
          if (was && same(base.get(c.id), c)) return was;
          const next = toClip(c, t.id, s, was);
          if (!was) return next;
          return {
            ...was,
            mediaId: next.mediaId,
            startTime: next.startTime,
            duration: next.duration,
            inPoint: next.inPoint,
            outPoint: next.outPoint,
            speed: next.speed,
            reversed: next.reversed,
            effects: was.effects?.length ? was.effects : next.effects,
            audioEffects: was.audioEffects?.length ? was.audioEffects : next.audioEffects,
          };
      });
      // 剪辑器里才有的片段（文字、图形）不在叙光轨道里，照样留着
      const own = old?.clips.filter((c) => !base.has(c.id)) ?? [];
      return {
        ...(old ?? { type: t.kind === 'audio' ? 'audio' : 'video', role: t.role ?? 'general', solo: false, transitions: [], syncLock: t.role !== 'music' }),
        id: t.id,
        name: t.name,
        locked: t.locked,
        muted: t.muted,
        hidden: t.kind !== 'audio' && t.muted,
        clips: [...clips, ...own].sort((a, b) => a.startTime - b.startTime),
      } as Track;
    });
  // 字幕在剪辑器里是字幕轨上的文字片段；这里更新改过的、去掉删了的，新字幕打开后再加
  const cues = new Map(cuesOf(timeline).map((c) => [c.id, c]));
  const captions = saved?.project.timeline.tracks.filter((x) => x.role === 'captions') ?? [];
  const captionTrackIds = new Set(captions.map((t) => t.id));
  const wrapWidthRatio = s.subtitleSafe !== undefined ? Math.max(0.2, Math.min(1, 1 - 2 * s.subtitleSafe)) : undefined;
  const ensureWrap = <T extends NonNullable<Project['textClips']>[number]>(clip: T): T =>
    wrapWidthRatio !== undefined && captionTrackIds.has(clip.trackId) && typeof clip.metadata?.wrapWidthRatio !== 'number'
      ? { ...clip, metadata: { ...clip.metadata, wrapWidthRatio } }
      : clip;
  const texts = (saved?.project.textClips ?? []).flatMap((x) => {
    const cue = cues.get(x.id);
    if (!cue) return base.has(x.id) ? [] : [ensureWrap(x)];
    const updated = same(base.get(x.id), cue) ? x : { ...x, text: cue.text ?? cue.label, startTime: cue.timeline_start_frame / fps, duration: cue.timeline_duration_frames / fps };
    return [ensureWrap(updated)];
  });
  const opened = new Map(tracks.flatMap((t) => t.clips.map((c) => [c.id, c])));
  const opening = new Map(timeline.tracks.flatMap((t) => (t.kind === 'video' ? t.clips : [])).reverse().map((c) => [c.shot_id, opened.get(c.id)]));
  const chapters = (s.project.settings.chapters ?? []).flatMap(({ name, shot_id }): Marker[] => {
    const clip = opening.get(shot_id);
    return clip ? [{ id: `${CHAPTER}${shot_id}`, time: clip.startTime, label: name, color: markerColorFromName(name), kind: 'chapter' }] : [];
  });
  const end = Math.max(0, ...timeline.tracks.flatMap((t) => t.clips.map((c) => c.timeline_start_frame + c.timeline_duration_frames)));
  return {
    ...(saved?.project ?? { createdAt: Date.now() }),
    id: s.project.id,
    name: s.project.title,
    modifiedAt: Date.now(),
    settings: { ...saved?.project.settings, ...size, frameRate: fps, sampleRate: timeline.audio_sample_rate, channels: 2 },
    mediaLibrary: { ...saved?.project.mediaLibrary, items: [
        ...[...s.assets.values()].filter(isMedia).map((a) => toMedia(a, fps)),
        ...new Map(timeline.tracks.filter((t) => t.kind !== 'subtitle').flatMap((t) => t.clips.filter((c) => !c.asset_id).map((c) => [mediaIdOf(c), pending(c, fps, size)]))).values(),
      ],
    },
    timeline: {
      ...saved?.project.timeline,
      markers: [...(saved?.project.timeline.markers ?? []).filter((m) => !m.id.startsWith(CHAPTER)), ...chapters],
      duration: end / fps,
      tracks: [...captions, ...tracks],
      subtitles: saved?.project.timeline.subtitles ?? [],
    },
    textClips: texts,
  } as Project;
}

/** 剪辑器开着时镜头做好了：占位的那几段换成真画面。 */
export function arrive(project: Project, timeline: TimelineState): Project {
  const made = new Map(timeline.tracks.flatMap((t) => t.clips.filter((c) => c.shot_id && c.asset_id).map((c) => [`${PENDING}${c.shot_id}`, c.asset_id!])));
  const swap = (id: string) => made.get(id) ?? id;
  return {
    ...project,
    mediaLibrary: { ...project.mediaLibrary, items: project.mediaLibrary.items.filter((m) => !made.has(m.id)) },
    timeline: { ...project.timeline, tracks: project.timeline.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (made.has(c.mediaId) ? { ...c, mediaId: swap(c.mediaId) } : c)) })) },
  };
}

/** 剪完写回叙光的轨道，引导、AI 辅助和自动成片看到的是同一条时间线。 */
export function toTracks(project: Project, timeline: TimelineState): TimelineTrack[] {
  const fps = fpsOf(timeline);
  const { width, height } = project.settings;
  const frames = (s: number) => Math.round(s * fps);
  const known = new Map(timeline.tracks.flatMap((t) => t.clips.map((c) => [c.id, c])));
  const old = new Map(timeline.tracks.map((t) => [t.id, t]));
  const media = new Map(project.mediaLibrary.items.map((m) => [m.id, m]));
  // 切开以后的每一段都还记得自己是哪个镜头，重拍后跟着换
  const shotOf = new Map([...known.values()].filter((c) => c.shot_id).map((c) => [mediaIdOf(c), c.shot_id]));
  const place = (id: string, start: number, end: number) => ({ id, timeline_start_frame: frames(start), timeline_duration_frames: Math.max(1, frames(end) - frames(start)) });
  const blank = { effects: [], transitions: [], keyframes: [] };
  const tracks = project.timeline.tracks.filter((t) => t.role !== 'captions').map((t, order): TimelineTrack => {
    const clips = t.clips
      .filter((c) => media.has(c.mediaId))
      .map((c): TimelineClip => {
        const { position, scale, rotation, crop, fitMode } = c.transform;
        return {
          ...blank,
          label: media.get(c.mediaId)!.name,
          shot_id: shotOf.get(c.mediaId),
          ...known.get(c.id),
          ...place(c.id, c.startTime, c.startTime + c.duration),
          asset_id: c.mediaId.startsWith(PENDING) ? null : c.mediaId,
          source_pts: frames(c.inPoint),
          speed: { num: Math.round((c.speed ?? 1) * 1000), den: 1000, reverse: Boolean(c.reversed) },
          transform: { x: position.x / width, y: position.y / height, scale: scale.x, rotation, fill: fitMode === 'cover', crop: crop && { left: crop.x, top: crop.y, right: 1 - crop.x - crop.width, bottom: 1 - crop.y - crop.height } },
          volume_db: decibel(c.volume),
          fade_in: frames(c.fade?.fadeIn ?? 0),
          fade_out: frames(c.fade?.fadeOut ?? 0),
          duck: Boolean(c.metadata?.liveDucking?.enabled),
          keyframes: (c.keyframes ?? []).map((kf) => ({ ...kf }) as Record<string, unknown>),
        };
      });
    const audio = t.type === 'audio' || (clips.length > 0 && clips.every((c) => media.get(c.asset_id!)?.type === 'audio'));
    const role = t.role === 'music' || t.role === 'dialogue' ? t.role : undefined;
    return { ...old.get(t.id), id: t.id, name: t.name, kind: audio ? 'audio' : 'video', role, order, locked: t.locked, muted: t.muted || t.hidden, clips };
  });
  const cues = timeline.tracks.find((t) => t.kind === 'subtitle') ?? { id: 'T1', name: '字幕轨', kind: 'subtitle' as const, order: tracks.length, locked: false, muted: false, clips: [] };
  const captions = new Set(project.timeline.tracks.filter((t) => t.role === 'captions').map((t) => t.id));
  const lines = (project.textClips ?? []).filter((x) => captions.has(x.trackId)).sort((a, b) => a.startTime - b.startTime);
  return [...tracks, { ...cues, clips: lines.map((x) => ({ ...blank, asset_id: null, source_pts: 0, ...known.get(x.id), ...place(x.id, x.startTime, x.startTime + x.duration), label: x.text.slice(0, 28), text: x.text })) }];
}
