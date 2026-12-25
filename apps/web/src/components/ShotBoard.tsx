import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { dropTargetForElements, draggable } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { dropTargetForExternal } from '@atlaskit/pragmatic-drag-and-drop/external/adapter';
import { containsFiles, getFiles } from '@atlaskit/pragmatic-drag-and-drop/external/file';
import { Box, Check, ChevronDown, Copy, Film, FolderInput, Lock, Music, Pencil, Plus, SlidersHorizontal, Sparkles, Trash2, Unlock, WandSparkles, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { Better } from '@/components/Better';
import { Chapters } from '@/components/Chapters';
import { MoreButton, RightClick, type Action } from '@/components/Actions';
import { Frame } from '@/components/Frame';
import { ShotClips } from '@/components/ShotClips';
import { ShotWords } from '@/components/ShotWords';
import { jobText } from '@/components/RunPanel';
import { narralumeApi } from '@/lib/api';
import { formatShortDuration } from '@/lib/time';
import type { JobRecord, ProjectRecord, ShotItem } from '@/lib/types';
import { Choice, Option, PILL } from '@/pages/media/ui';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

/** 镜头现在到哪一步，全站一个说法。 */
export function shotState(shot: ShotItem, job?: JobRecord): string {
  if (job && (!JOB_ENDED.includes(job.state) || job.state === 'failed')) return jobText(job);
  if (shot.preview_url) return '已有画面';
  return shot.status === 'needs_media' || shot.status === 'needs_design' ? '需要你的素材' : '还没出片';
}

interface Dropped {
  onShot?: (shotId: string) => void;
  onAsset?: (assetId: string) => void;
  onFiles?: (files: File[]) => void;
}
/** 能放东西的地方：镜头卡片、素材栏里的素材、电脑里拖来的文件。 */
export function useDropOn(ref: React.RefObject<HTMLElement | null>, on: Dropped): boolean {
  const [over, setOver] = useState(false);
  const now = useRef(on);
  now.current = on;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const hover = { onDragEnter: () => setOver(true), onDragLeave: () => setOver(false) };
    const inside = dropTargetForElements({
      element,
      ...hover,
      canDrop: ({ source }) => Boolean((source.data.shotId && now.current.onShot) || (source.data.assetId && now.current.onAsset)),
      onDrop: ({ source, location }) => {
        setOver(false);
        if (location.current.dropTargets[0]?.element !== element) return;
        if (source.data.shotId) now.current.onShot?.(String(source.data.shotId));
        else now.current.onAsset?.(String(source.data.assetId));
      },
    });
    const outside = dropTargetForExternal({
      element,
      ...hover,
      canDrop: (e) => Boolean(now.current.onFiles) && containsFiles(e),
      onDrop: ({ source, location }) => {
        setOver(false);
        if (location.current.dropTargets[0]?.element === element) now.current.onFiles?.(getFiles({ source }));
      },
    });
    return () => (inside(), outside());
  }, [ref]);
  return over;
}

const TrayItem: React.FC<{ id: string; name: string; sound: boolean }> = ({ id, name, sound }) => {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => draggable({ element: ref.current!, getInitialData: () => ({ assetId: id }) }), [id]);
  return (
    <li ref={ref} data-testid="tray-item" title={name} className="cursor-grab overflow-hidden rounded-lg border border-[var(--border-subtle)] hover:border-[var(--accent)]">
      {sound ? <span className="flex aspect-video items-center justify-center bg-[var(--surface-raised)] text-[var(--muted)]"><Music className="h-4 w-4" /></span> : <img src={`/api/v1/assets/${id}/thumbnail`} alt={name} draggable={false} loading="lazy" className="aspect-video w-full object-cover" />}
    </li>
  );
};

/** 素材栏：这部片子的和全部素材，拖到镜头上就用它当画面。 */
export const AssetTray: React.FC<{ projectId: string; className?: string }> = ({ projectId, className = '' }) => {
  const [all, setAll] = useState(false);
  const { data } = useQuery({ queryKey: ['assets', all ? '' : projectId], queryFn: () => narralumeApi.listAssets(all ? undefined : projectId) });
  const items = (data?.items ?? []).filter((a) => /^(video|image)\//.test(a.mime) && !/^(library$|cast-)/.test(a.project_id ?? '')).slice(0, 120);
  return (
    <div className={`flex min-h-0 flex-col gap-3 ${className}`}>
      <div role="radiogroup" aria-label="看哪些素材" className="flex gap-1.5">
        {([[false, '这部片子'], [true, '全部素材']] as const).map(([v, label]) => (
          <button key={label} type="button" role="radio" aria-checked={all === v} aria-pressed={all === v} onClick={() => setAll(v)} className={PILL}>
            {label}
          </button>
        ))}
      </div>
      {data && items.length === 0 && <p className="text-[12.5px] text-[var(--muted)]">这里还没有图片和视频。从电脑里直接拖到镜头上也行。</p>}
      <ul className="grid min-h-0 grid-cols-2 gap-2 overflow-y-auto">
        {items.map((a) => (
          <TrayItem key={a.id} id={a.id} name={a.original_name} sound={a.mime.startsWith('audio/')} />
        ))}
      </ul>
    </div>
  );
};

interface CardProps {
  project: ProjectRecord;
  shot: ShotItem;
  index: number;
  fps: number;
  job?: JobRecord;
  picked: boolean;
  picking: boolean;
  editing: boolean;
  actions: Action[];
  drop: Dropped;
  onPick: () => void;
  onOpen: () => void;
  onEdit: (open: boolean) => void;
  onSave: (patch: Partial<ShotItem>) => void;
  onLock: () => void;
}
const Card: React.FC<CardProps> = ({ project, shot, index, fps, job, picked, picking, editing, actions, drop, onPick, onOpen, onEdit, onSave, onLock }) => {
  const ref = useRef<HTMLLIElement>(null);
  const over = useDropOn(ref, drop);
  useEffect(() => draggable({ element: ref.current!, canDrag: () => !editing, getInitialData: () => ({ shotId: shot.id }) }), [shot.id, editing]);
  const people = (shot.camera.people as string[] | undefined) ?? [];
  const [words, setWords] = useState({ prompt: shot.prompt, references: (shot.camera.references as string[] | undefined) ?? [] });
  useEffect(() => setWords({ prompt: shot.prompt, references: (shot.camera.references as string[] | undefined) ?? [] }), [editing, shot]);
  return (
    <RightClick actions={actions}>
      <li ref={ref} data-testid="shot-card" className={`group overflow-hidden rounded-2xl border bg-[var(--surface)] ${over || picked ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40' : 'border-[var(--border-subtle)] hover:border-[var(--border)]'}`}>
        <div className="relative">
          <button type="button" title="在时间线里看这个镜头" aria-label={`在时间线里看“${shot.title}”`} onClick={(e) => (picking || e.ctrlKey || e.metaKey || e.shiftKey ? onPick() : onOpen())} className="block w-full">
            <Frame src={shot.preview_url} alt={shot.title} empty="出片后显示画面" className="aspect-video w-full object-cover" />
          </button>
          <button type="button" role="checkbox" aria-checked={picked} aria-label={`选中“${shot.title}”`} onClick={onPick} className={`absolute left-2.5 top-2.5 flex h-6 w-6 items-center justify-center rounded-full border ${picked ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]' : `border-white/70 bg-black/40 text-transparent focus-visible:opacity-100 group-hover:opacity-100 ${picking ? '' : 'opacity-0'}`}`}>
            <Check className="h-3.5 w-3.5" />
          </button>
          <span className="absolute bottom-2.5 left-2.5 rounded-md bg-black/65 px-2 py-0.5 text-[11.5px] text-white">{shotState(shot, job)}</span>
          {Boolean(shot.camera.previz) && <span className="absolute right-2.5 top-2.5 rounded-md bg-black/65 px-2 py-0.5 text-[11.5px] text-white">照预演</span>}
          <span className="timecode absolute bottom-2.5 right-2.5 rounded-md bg-black/65 px-2 py-0.5 text-[11.5px] text-white">{formatShortDuration(shot.duration_frames, fps)}</span>
        </div>
        {editing ? (
          <form
            className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              onSave({ title: String(f.get('title')), prompt: words.prompt, camera: { ...shot.camera, references: words.references }, duration_frames: Math.max(1, Math.round(Number(f.get('seconds')) * fps)) });
              onEdit(false);
            }}
          >
            <div className="flex gap-2">
              <input name="title" autoFocus defaultValue={shot.title} aria-label="镜头名称" className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] text-[var(--text)]" />
              <label className="flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
                <input name="seconds" type="number" min="0.5" step="0.1" defaultValue={Number((shot.duration_frames / fps).toFixed(1))} aria-label="镜头时长" className="w-16 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[13px] text-[var(--text)]" />
                秒
              </label>
            </div>
            <ShotWords project={project} prompt={words.prompt} references={words.references} onChange={(prompt, references) => setWords({ prompt, references })} />
            <ShotClips projectId={project.id} shot={shot} />
            <Better kind="video" text={words.prompt} shotId={shot.id} onChange={(prompt) => setWords({ ...words, prompt })} />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => onEdit(false)} className={PILL}>
                不改了
              </button>
              <button type="submit" className="btn-iris rounded-full px-4 py-1.5 text-[12.5px] font-medium">
                完成
              </button>
            </div>
          </form>
        ) : (
          <div className="flex items-center gap-2.5 py-3 pl-4 pr-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[12px] font-semibold text-[var(--text)]">{index + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium text-[var(--text)]">{shot.title}</span>
              <span className="block truncate text-[12px] text-[var(--muted)]">{people.length ? people.join('、') : '没有人物'}</span>
            </span>
            <button type="button" aria-pressed={shot.locked} aria-label={shot.locked ? '解锁镜头' : '锁定镜头，防误改'} title={shot.locked ? '解锁镜头' : '锁定镜头，防误改'} onClick={onLock} className={`flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--surface-hover)] ${shot.locked ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}`}>
              {shot.locked ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
            </button>
            <MoreButton label={`“${shot.title}”的操作`} actions={actions} className="text-[var(--muted)] hover:bg-[var(--surface-hover)]" />
          </div>
        )}
      </li>
    </RightClick>
  );
};

interface Scene {
  id: string;
  name: string;
  shots: ShotItem[];
}
const SceneHead: React.FC<{ scene: Scene; number: number; fps: number; open: boolean; onOpen: () => void; onAdd: () => void; onFilm?: () => void; drop: Dropped }> = ({ scene, number, fps, open, onOpen, onAdd, onFilm, drop }) => {
  const ref = useRef<HTMLDivElement>(null);
  const over = useDropOn(ref, drop);
  const people = [...new Set(scene.shots.flatMap((s) => (s.camera.people as string[] | undefined) ?? []))];
  return (
    <div ref={ref} className={`flex items-center gap-3 rounded-xl px-1 py-1.5 ${over ? 'bg-[var(--accent-soft)] ring-2 ring-[var(--accent)]/40' : ''}`}>
      <button type="button" aria-expanded={open} onClick={onOpen} className="flex min-w-0 items-center gap-2 text-left">
        <ChevronDown className={`h-4 w-4 shrink-0 text-[var(--muted)] ${open ? '' : '-rotate-90'}`} />
        <h2 className="truncate text-[15.5px] font-semibold text-[var(--text)]">
          第 {number} 场{scene.name && `，${scene.name}`}
        </h2>
      </button>
      <span className="truncate text-[12.5px] text-[var(--muted)]">
        {scene.shots.length} 个镜头，{formatShortDuration(scene.shots.reduce((n, s) => n + s.duration_frames, 0), fps)}
        {people.length > 0 && `，${people.join('、')}`}
      </span>
      {scene.shots.length > 1 && (
        <button type="button" disabled={!onFilm} title="这一场的镜头一次拍完，人、声音和地点前后一样，拍完自动分到每个镜头" onClick={onFilm} className={`${PILL} ml-auto`}>
          <Film className="h-3.5 w-3.5" />
          连着拍这一场
        </button>
      )}
      <button type="button" onClick={onAdd} className={`${PILL} ${scene.shots.length > 1 ? '' : 'ml-auto'}`}>
        <Plus className="h-3.5 w-3.5" />
        加镜头
      </button>
    </div>
  );
};

/** 分镜板：按场分组，能拖着换顺序、换场，能一批一起改，每一步都能撤回。 */
export const ShotBoard: React.FC<{ project: ProjectRecord; fps: number }> = ({ project, fps }) => {
  const navigate = useNavigate();
  const { jobs, setTouching, changeShots, rollbackProjectRevision, submitShotGenerate, useOwnMedia, putAssetOnShot, filmScene, filmShots } = useStudioStore();
  const [picked, setPicked] = useState<string[]>([]);
  const [editing, setEditing] = useState('');
  const [closed, setClosed] = useState<string[]>([]);
  const shots = project.shots ?? [];
  const chosen = shots.filter((s) => picked.includes(s.id));
  const scenes: Scene[] = [];
  for (const s of shots) {
    const last = scenes.at(-1);
    if (last?.id === s.scene_id) last.shots.push(s);
    else scenes.push({ id: s.scene_id, name: String(s.camera.place ?? ''), shots: [s] });
  }
  const jobOf = (s: ShotItem) => jobs[project.id]?.find((j) => j.params.shot_id === s.id || (j.params.one_scene as { shot_id: string }[] | undefined)?.some((p) => p.shot_id === s.id));
  const toggle = (id: string) => setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  /** 做完弹一条“撤回”，点了就回到动手之前。 */
  const act = async (done: string, work: () => Promise<unknown>) => {
    const before = project.current_revision;
    if (!(await work()) || !before) return;
    toast(done, { id: 'undo', duration: 8000, action: { label: '撤回', onClick: () => void rollbackProjectRevision(project.id, before) } });
  };
  const remove = (ids: string[]) => act(`删掉了 ${ids.length} 个镜头`, () => changeShots(project.id, '删除镜头', 'delete_shot', { shot_ids: ids })).then(() => setPicked([]));
  /** 挪到某一场、某个镜头的位置上；不指定就放到那一场最后。 */
  const move = (ids: string[], sceneId: string, to?: string) =>
    act('挪好了', async () => {
      const rest = shots.map((s) => s.id).filter((id) => !ids.includes(id));
      const at = to ? shots.findIndex((s) => s.id === to) : Math.max(-1, ...rest.map((id, i) => (shots.find((s) => s.id === id)!.scene_id === sceneId ? i : -1))) + 1;
      rest.splice(to ? at : at || rest.length, 0, ...ids);
      if (shots.some((s) => ids.includes(s.id) && s.scene_id !== sceneId) && !(await changeShots(project.id, '换场', 'update_shot', { shot_ids: ids, scene_id: sceneId }))) return false;
      return changeShots(project.id, '调整顺序', 'reorder_shots', { shot_ids: rest });
    });
  const add = (scene: Scene) => changeShots(project.id, '添加镜头', 'add_shot', { title: `新镜头 ${shots.length + 1}`, scene_id: scene.id, after: scene.shots.at(-1)!.id, camera: { place: scene.name } });
  const fresh = () => `scene-${Date.now()}`;
  const places = (ids: string[]) => [...scenes.map((s, i) => ({ label: `第 ${i + 1} 场${s.name && `，${s.name}`}`, run: () => void move(ids, s.id) })), { label: '单独成一场', run: () => void move(ids, fresh()) }];
  const drawable = (s: ShotItem) => !s.locked && !['needs_media', 'needs_design'].includes(s.status) && (!jobOf(s) || JOB_ENDED.includes(jobOf(s)!.state));
  const touchShot = (s: ShotItem) => setTouching({ title: s.title, assets: [{ id: s.preview_url!.split('/').at(-2)!, mime: s.preview_mime ?? 'image/png' }], projectId: project.id, shotId: s.id });
  const actionsOf = (s: ShotItem): Action[] => [
    { label: '在时间线里看', icon: Film, run: () => navigate(`/projects/${project.id}/manual?shot=${s.id}`) },
    { label: '改名字、内容和时长', icon: Pencil, off: s.locked, run: () => setEditing(s.id) },
    { label: s.preview_url ? '再出一版' : '出片', icon: Sparkles, off: !drawable(s), run: () => void submitShotGenerate(project.id, s.id) },
    { label: '处理画面', icon: SlidersHorizontal, off: s.locked || !s.preview_url, run: () => touchShot(s) },
    { label: '到画布上改', icon: WandSparkles, off: s.locked || !s.preview_url, run: () => navigate(`/projects/${project.id}/canvas?shot=${s.id}`) },
    { label: '预演走位和镜头', icon: Box, run: () => navigate(`/projects/${project.id}/stage?shot=${s.id}`) },
    ...(s.camera.previz ? [{ label: '不照预演小样了', icon: X, off: s.locked, run: () => void act('以后不照小样拍了', () => changeShots(project.id, '不照预演小样', 'update_shot', { shot_id: s.id, camera: { ...s.camera, previz: '' } })) }] : []),
    { label: '复制一个', icon: Copy, run: () => void changeShots(project.id, '复制镜头', 'add_shot', { title: s.title, prompt: s.prompt, duration_frames: s.duration_frames, camera: s.camera, scene_id: s.scene_id, after: s.id }) },
    { label: '挪到别的场', icon: FolderInput, more: places([s.id]) },
    { label: s.locked ? '解锁' : '锁定', icon: s.locked ? Unlock : Lock, run: () => void changeShots(project.id, '锁定镜头', 'update_shot', { shot_id: s.id, locked: !s.locked }) },
    { label: '删除', icon: Trash2, danger: true, off: s.locked, run: () => void remove([s.id]) },
  ];

  return (
    <div className="space-y-7">
      <Chapters project={project} fps={fps} onPick={setPicked} drawable={drawable} />
      {scenes.map((scene, n) => {
        const key = `${scene.id}:${scene.shots[0].id}`;
        const open = !closed.includes(key);
        return (
          <section key={key} data-testid="scene" className="space-y-3">
            <SceneHead
              scene={scene}
              number={n + 1}
              fps={fps}
              open={open}
              onOpen={() => setClosed(open ? [...closed, key] : closed.filter((k) => k !== key))}
              onAdd={() => void add(scene)}
              onFilm={scene.shots.every(drawable) ? () => void filmScene(project.id, scene.id) : undefined}
              drop={{ onShot: (id) => void move([id], scene.id) }}
            />
            {open && (
              <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {scene.shots.map((s) => (
                  <Card
                    project={project}
                    key={s.id}
                    shot={s}
                    index={shots.indexOf(s)}
                    fps={fps}
                    job={jobOf(s)}
                    picked={picked.includes(s.id)}
                    picking={chosen.length > 0}
                    editing={editing === s.id}
                    actions={actionsOf(s)}
                    drop={{
                      onShot: (id) => id !== s.id && void move(picked.includes(id) ? picked : [id], s.scene_id, s.id),
                      ...(s.locked ? {} : { onAsset: (id: string) => void act('换成了这个素材', () => putAssetOnShot(project.id, s.id, id)), onFiles: (files: File[]) => files[0] && void useOwnMedia(project.id, s.id, files[0]) }),
                    }}
                    onPick={() => toggle(s.id)}
                    onOpen={() => navigate(`/projects/${project.id}/manual?shot=${s.id}`)}
                    onEdit={(v) => setEditing(v ? s.id : '')}
                    onSave={(patch) => void changeShots(project.id, '修改镜头', 'update_shot', { shot_id: s.id, ...patch })}
                    onLock={() => void changeShots(project.id, '锁定镜头', 'update_shot', { shot_id: s.id, locked: !s.locked })}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {chosen.length > 0 && (
        <div role="toolbar" aria-label="批量操作" className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-2 pl-5 pr-2.5 text-[13.5px] text-[var(--text)] shadow-2xl">
          <span className="whitespace-nowrap">选了 {chosen.length} 个镜头</span>
          <button type="button" onClick={() => setPicked(shots.map((s) => s.id))} className={PILL}>
            全选
          </button>
          <button type="button" disabled={!chosen.some(drawable)} onClick={() => void filmShots(project.id, chosen.filter(drawable).map((s) => s.id))} className={PILL}>
            <Sparkles className="h-3.5 w-3.5" />
            出片
          </button>
          <button type="button" onClick={() => void act('改好了', () => changeShots(project.id, '锁定镜头', 'update_shot', { shot_ids: chosen.map((s) => s.id), locked: !chosen.every((s) => s.locked) }))} className={PILL}>
            <Lock className="h-3.5 w-3.5" />
            {chosen.every((s) => s.locked) ? '解锁' : '锁定'}
          </button>
          <Choice label="挪到" value="">
            {(close) => places(chosen.map((s) => s.id)).map((m) => <Option key={m.label} on={false} onClick={() => (m.run(), close())}>{m.label}</Option>)}
          </Choice>
          <button type="button" data-testid="delete-shots" disabled={chosen.some((s) => s.locked)} onClick={() => void remove(chosen.map((s) => s.id))} className={PILL}>
            <Trash2 className="h-3.5 w-3.5" />
            删除
          </button>
          <button type="button" aria-label="不选了" onClick={() => setPicked([])} className="rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--text)]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
};
