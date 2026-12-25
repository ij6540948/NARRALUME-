import React, { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Film, X } from 'lucide-react';

import { MediaVideoPlayer } from '@/components/ShotPlayer';
import { PartPicker, PickAsset, usePart } from '@/components/Touchup';
import { narralumeApi } from '@/lib/api';
import type { PlatformOptions, ShotClip, ShotItem } from '@/lib/types';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { PILL, Spin } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

/** 看着原片框住几秒；一开始框的是配置里允许的最短一段，由用户拉。 */
const Choose: React.FC<{ film: string; rule: PlatformOptions['clip_rule']; busy: boolean; onUse: (part: [number, number]) => void }> = ({ film, rule, busy, onUse }) => {
  const player = useRef<HTMLVideoElement>(null);
  const { seek, stopAt, look } = usePart(player);
  const [long, setLong] = useState<number | null>(null);
  const [part, setPart] = useState<[number, number]>([0, rule.least]);
  const fits = long !== null && long >= rule.least;
  return (
    <>
      <MediaVideoPlayer
        videoRef={player}
        src={`/api/v1/assets/${film}/content`}
        muted
        playsInline
        showFullscreen={false}
        onTimeUpdate={stopAt}
        onLoadedMetadata={(e) => setLong(e.currentTarget.duration)}
        className="max-h-[220px] w-full rounded-lg"
      />
      {fits && <PartPicker long={long} rule={rule} value={part} onChange={setPart} onLook={look} onPlay={() => seek(...part)} />}
      {long !== null && !fits && <p className="text-[12.5px]">这段太短，至少要 {rule.least} 秒。</p>}
      <div className="flex justify-end">
        <button type="button" disabled={busy || !fits} onClick={() => onUse(part)} className={PILL}>
          {busy && <Spin />}
          就照这几秒
        </button>
      </div>
    </>
  );
};

/** 照着片段拍：挑一段视频，框住几秒，这个镜头学它的动作和运镜。 */
export const ShotClips: React.FC<{ projectId: string; shot: ShotItem }> = ({ projectId, shot }) => {
  const { selectProject, setToast } = useStudioStore();
  const rule = usePlatformOptions().data?.clip_rule;
  const [picking, setPicking] = useState(false);
  const [film, setFilm] = useState('');
  const act = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSuccess: async () => {
      setPicking(false);
      setFilm('');
      await selectProject(projectId);
    },
    onError: (err) => setToast(err.message),
  });
  if (!rule) return null;
  const clips = (shot.camera.clips ?? []) as ShotClip[];
  return (
    <div data-testid="shot-clips" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {clips.map((c) => (
          <span key={c.asset} className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] py-0.5 pl-2 pr-1.5 text-[12px] text-[var(--text)]">
            <Film className="h-3.5 w-3.5" />
            <span className="max-w-[140px] truncate">{c.name}</span>
            <span className="tabular-nums text-[var(--muted)]">
              {c.from.toFixed(1)} 到 {c.to.toFixed(1)} 秒
            </span>
            <button type="button" aria-label={`不照“${c.name}”拍`} disabled={act.isPending || shot.locked} onClick={() => act.mutate(() => narralumeApi.dropClip(projectId, shot.id, c.asset))} className="rounded-full p-0.5 text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <button type="button" aria-expanded={picking} disabled={shot.locked || clips.length >= rule.max} onClick={() => setPicking(!picking)} className={PILL}>
          <Film className="h-3.5 w-3.5" />
          照着片段拍
        </button>
      </div>
      {picking && (
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3">
          <PickAsset kind="video" label="挑一段视频，学它的动作和运镜" value={film} onPick={setFilm} />
          {film && <Choose key={film} film={film} rule={rule} busy={act.isPending} onUse={([from, to]) => act.mutate(() => narralumeApi.addClip(projectId, shot.id, film, from, to))} />}
        </div>
      )}
    </div>
  );
};
