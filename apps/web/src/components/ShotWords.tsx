import React, { useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Loader2, RotateCcw, Upload, X } from 'lucide-react';

import { small } from '@/components/Frame';
import { MentionField } from '@/components/MentionBox';
import { narralumeApi } from '@/lib/api';
import type { Mentioned, ProjectRecord } from '@/lib/types';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { useStudioStore } from '@/store/useStudioStore';

const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40';

/** 从素材里挑一张图，或者从电脑里选一张。 */
export const PickPicture: React.FC<{ projectId: string; label: string; onPick: (assetId: string) => void }> = ({ projectId, label, onPick }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const { data } = useQuery({ queryKey: ['assets', ''], queryFn: () => narralumeApi.listAssets(), enabled: open });
  const pictures = (data?.items ?? []).filter((a) => a.mime.startsWith('image/')).slice(0, 60);
  const take = (id: string) => (onPick(id), setOpen(false));
  const upload = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const asset = await narralumeApi.uploadAssetFile(file, projectId, { rightsBasis: 'owned' });
      await cache.invalidateQueries({ queryKey: ['assets'] });
      take(String(asset.id));
    } catch (err) {
      setToast((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className={PILL}>
        <ImagePlus className="h-3.5 w-3.5" />
        {label}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-testid="pick-picture" sideOffset={8} collisionPadding={12} className="z-[90] w-[min(420px,92vw)] rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-3 shadow-2xl">
          <label className={`${PILL} w-fit cursor-pointer focus-within:border-[var(--accent)]`}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Upload className="h-3.5 w-3.5" />}
            从电脑里选
            <input type="file" accept="image/*" className="sr-only" disabled={busy} onChange={(e) => void upload(e.target.files?.[0])} />
          </label>
          <ul className="mt-3 grid max-h-[280px] grid-cols-4 gap-2 overflow-y-auto">
            {pictures.map((a) => (
              <li key={a.id}>
                <button type="button" title={a.original_name} aria-label={`用“${a.original_name}”`} onClick={() => take(a.id)} className="block w-full overflow-hidden rounded-lg border border-transparent hover:border-[var(--accent)]">
                  <img src={small(a.id)!} alt="" loading="lazy" className="aspect-square w-full object-cover" />
                </button>
              </li>
            ))}
          </ul>
          {data && pictures.length === 0 && <p className="mt-3 text-[12.5px] text-[var(--muted)]">素材里还没有图片。</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** 镜头描述：打 @ 点名保留 TipTap 结构化节点并自动带上对应参考图；不想要的点叉拿掉。 */
export const ShotWords: React.FC<{ project: ProjectRecord; prompt: string; references: string[]; onChange: (prompt: string, references: string[]) => void }> = ({ project, onChange, ...given }) => {
  const now = useRef(given); // 点名时文字和参考图在同一下里先后变，都从最新的往下改
  now.current = given;
  const seenMentionIds = useRef<Set<string>>(new Set(given.references));
  const { prompt, references } = given;
  const most = usePlatformOptions().data?.most_pictures;
  const sheets = project.script_data?.sheets ?? {};
  const seenSheetNames = useRef<Set<string>>(new Set(Object.keys(sheets).filter((name) => given.prompt.includes(name))));
  const assets = useQuery({ queryKey: ['assets', project.id], queryFn: () => narralumeApi.listAssets(project.id) }).data?.items ?? [];
  const options: Mentioned[] = [
    ...Object.entries(sheets).map(([name, s]) => ({ kind: 'sheet' as const, id: name, name, picture: small(s.asset_id) })),
    ...assets.filter((a) => a.mime.startsWith('image/')).map((a) => ({ kind: 'asset' as const, id: a.id, name: a.original_name, picture: small(a.id) })),
  ];
  const change = (text: string, refs: string[]) => {
    now.current = { prompt: text, references: refs };
    onChange(text, refs);
  };
  const write = (text: string) => {
    const nextRefs = [...now.current.references];
    for (const name of Object.keys(sheets)) {
      if (!name) continue;
      if (text.includes(name)) {
        if (!seenSheetNames.current.has(name)) {
          seenSheetNames.current.add(name);
          if (!nextRefs.includes(name)) nextRefs.push(name);
        }
      } else {
        seenSheetNames.current.delete(name);
      }
    }
    change(text, nextRefs);
  };
  const add = (id: string) => !now.current.references.includes(id) && change(now.current.prompt, [...now.current.references, id]);
  const syncMentions = (mentions: Mentioned[]) => {
    const nextIds = new Set(mentions.map((m) => m.id));
    const added = [...nextIds].filter((id) => !seenMentionIds.current.has(id) && !now.current.references.includes(id));
    seenMentionIds.current = nextIds;
    if (added.length) change(now.current.prompt, [...now.current.references, ...added]);
  };
  /** 拿掉一张，后面的往前挪，描述里写的“第几张图”跟着改。 */
  const drop = (at: number) =>
    change(
      prompt.replace(/<?Picture (\d+)>?/g, (whole, n: string) => (+n === at + 1 ? (references[at] in sheets ? references[at] : '') : +n > at + 1 ? whole.replace(n, String(+n - 1)) : whole)),
      references.filter((_, i) => i !== at),
    );
  return (
    <div className="space-y-2">
      <MentionField value={prompt} options={options} label="画面描述" placeholder="这个镜头拍什么。打 @ 点名角色或素材，会自动带上参考图" onChange={write} onPick={(m) => add(m.id)} onMentionsChange={syncMentions} />
      <div data-testid="shot-references" className="flex flex-wrap items-center gap-2">
        {references.map((r, i) => {
          const name = r in sheets ? r : (assets.find((a) => a.id === r)?.original_name ?? '参考图');
          const picture = small(r in sheets ? sheets[r].asset_id : r);
          return (
            <span key={r} className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] py-0.5 pl-1 pr-1.5 text-[12px] text-[var(--text)]">
              {picture ? <img src={picture} alt="" className="h-6 w-6 rounded-full object-cover" /> : <span className="h-6 w-6 rounded-full bg-[var(--surface-hover)]" />}
              <span className="max-w-[110px] truncate">{name}</span>
              {!picture && <span className="text-[var(--muted)]">还没画</span>}
              <button type="button" aria-label={`不参考“${name}”`} onClick={() => drop(i)} className="rounded-full p-0.5 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                <X className="h-3 w-3" />
              </button>
            </span>
          );
        })}
        <PickPicture projectId={project.id} label="加参考图" onPick={add} />
        {most && references.length > 0 && (
          <span role={references.length > most ? 'alert' : undefined} className="text-[12px] text-[var(--muted)]">
            {references.length > most ? `最多 ${most} 张，现在 ${references.length} 张，去掉几张才能出片` : `${references.length} 张，最多 ${most} 张`}
          </span>
        )}
      </div>
    </div>
  );
};

/** 影视指导：挑一张喜欢的画面，全片跟着它的颜色、光线和质感。 */
export const FilmLook: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const saveSettings = useStudioStore((s) => s.updateProjectSettings);
  const look = project.settings.look as string | undefined;
  return (
    <section data-testid="film-look" className="surface-card flex flex-wrap items-center gap-4 p-4">
      {look && <img src={small(look)!} alt="全片照着走的画面" className="h-16 w-28 rounded-lg object-cover" />}
      <div className="min-w-0 flex-1">
        <h2 className="text-[14.5px] font-semibold text-[var(--text)]">全片气质</h2>
        <p className="text-[12.5px] text-[var(--muted)]">{look ? '后面画的角色、场景和每个镜头，颜色、光线和质感都照这张。里面的人和东西不会带进片子。' : '挑一张喜欢的画面，全片的颜色、光线和质感都跟着它走。'}</p>
      </div>
      <PickPicture projectId={project.id} label={look ? '换一张' : '挑一张'} onPick={(id) => void saveSettings(project.id, { look: id })} />
      {look && (
        <button type="button" onClick={() => void saveSettings(project.id, { look: null })} className={PILL}>
          不用了
        </button>
      )}
    </section>
  );
};

/** 改了人物、场景或描述以后，哪些镜头还是旧样子；重不重拍由用户挑。 */
export const OutOfDate: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const { changeShots, submitShotGenerate, jobs } = useStudioStore();
  const [skip, setSkip] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const { data, refetch } = useQuery({ queryKey: ['out-of-date', project.id, project.current_revision, jobs[project.id]?.length], queryFn: () => narralumeApi.outOfDate(project.id) });
  const items = data?.items ?? [];
  if (!items.length) return null;
  const chosen = items.filter((i) => !i.locked && !skip.includes(i.shot_id));
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    await work();
    await refetch();
    setBusy(false);
  };
  return (
    <section data-testid="out-of-date" className="surface-card space-y-3 p-4">
      <h2 className="text-[14.5px] font-semibold text-[var(--text)]">{items.length} 个镜头还是改之前的样子</h2>
      <ul className="space-y-1.5">
        {items.map((i) => (
          <li key={i.shot_id}>
            <label className="flex items-center gap-2.5 text-[13px] text-[var(--text)]">
              <input type="checkbox" disabled={i.locked} checked={!i.locked && !skip.includes(i.shot_id)} onChange={() => setSkip((now) => (now.includes(i.shot_id) ? now.filter((x) => x !== i.shot_id) : [...now, i.shot_id]))} className="h-4 w-4 accent-[var(--accent)]" />
              <span className="shrink-0">
                {i.number}. {i.title}
              </span>
              <span className="truncate text-[12.5px] text-[var(--muted)]">
                {i.why.join('，')}
                {i.locked && '。锁着，解锁后才能重拍'}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <button type="button" disabled={busy || !chosen.length} onClick={() => void act(() => chosen.reduce((before, i) => before.then((ok) => ok && submitShotGenerate(project.id, i.shot_id)), Promise.resolve(true)))} className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-50">
          <RotateCcw className="h-3.5 w-3.5" />
          重拍这 {chosen.length} 个
        </button>
        <button type="button" disabled={busy || !chosen.length} onClick={() => void act(() => changeShots(project.id, '保留旧画面', 'fine_as_is', { shot_ids: chosen.map((i) => i.shot_id) }))} className={PILL}>
          就用现在的，不用重拍
        </button>
      </div>
    </section>
  );
};
