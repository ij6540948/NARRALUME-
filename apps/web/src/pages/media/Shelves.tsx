import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Folder, FolderPlus, Pencil, ScanEye, Star, Trash2, X } from 'lucide-react';

import { RightClick } from '@/components/Actions';
import { narralumeApi } from '@/lib/api';
import type { AssetRecord, LibraryFind } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { Choice, Option, PILL, PRIMARY, Spin } from './ui';

const DAYS = [
  [0, '不限'],
  [1, '今天'],
  [7, '最近七天'],
  [30, '最近一个月'],
  [90, '最近三个月'],
] as const;
const useCollections = () => useQuery({ queryKey: ['assets', 'collections'], queryFn: narralumeApi.listCollections });

/** 一起找：来源、时间、哪部片子、画面里有谁。 */
export const Finders: React.FC<{ find: LibraryFind; origins: Array<{ id: string; name: string }>; people: string[]; onChange: (next: Partial<LibraryFind>) => void }> = ({ find, origins, people, onChange }) => {
  const projects = useStudioStore((s) => s.projects);
  const pick = (label: string, field: 'origin' | 'project_id' | 'who', list: Array<{ id: string; name: string }>) =>
    list.length > 0 && (
      <Choice label={label} value={list.find((x) => x.id === find[field])?.name ?? '不限'}>
        {(close) => [{ id: '', name: '不限' }, ...list].map((x) => <Option key={x.id} on={(find[field] ?? '') === x.id} onClick={() => (onChange({ [field]: x.id }), close())}>{x.name}</Option>)}
      </Choice>
    );
  return (
    <div role="group" aria-label="按条件找" className="flex flex-wrap items-center gap-2">
      {pick('来源', 'origin', origins)}
      <Choice label="时间" value={DAYS.find(([n]) => n === (find.days ?? 0))![1]}>
        {(close) => DAYS.map(([n, name]) => <Option key={n} on={(find.days ?? 0) === n} onClick={() => (onChange({ days: n }), close())}>{name}</Option>)}
      </Choice>
      {pick('片子', 'project_id', projects.map((p) => ({ id: p.id, name: p.title })))}
      {pick('有谁', 'who', people.map((name) => ({ id: name, name })))}
      {(find.origin || find.days || find.project_id || find.who) && (
        <button type="button" onClick={() => onChange({ origin: '', days: 0, project_id: '', who: '' })} className="px-2 text-[13px] text-[var(--muted)] hover:text-[var(--text)]">
          清掉条件
        </button>
      )}
    </div>
  );
};

/** 集合和标签：点一下只看这一堆，右键集合能改名、拆掉。 */
export const Shelves: React.FC<{ find: LibraryFind; tags: string[]; onChange: (next: Partial<LibraryFind>) => void }> = ({ find, tags, onChange }) => {
  const cache = useQueryClient();
  const setToast = useStudioStore((s) => s.setToast);
  const [naming, setNaming] = useState('');
  const list = useCollections().data?.items ?? [];
  const act = (work: Promise<unknown>) => void work.then(() => cache.invalidateQueries({ queryKey: ['assets'] })).catch((err: Error) => setToast(err.message));
  return (
    <>
      {list.length > 0 && (
        <div role="group" aria-label="集合" className="flex flex-wrap gap-2">
          {list.map((c) =>
            naming === c.id ? (
              <input
                key={c.id}
                autoFocus
                defaultValue={c.title}
                aria-label="集合的新名字"
                onKeyDown={(e) => (e.key === 'Enter' ? e.currentTarget.blur() : e.key === 'Escape' && setNaming(''))}
                onBlur={(e) => {
                  const title = e.target.value.trim();
                  setNaming('');
                  if (title && title !== c.title) act(narralumeApi.renameCollection(c.id, title));
                }}
                className="w-[150px] rounded-full border border-[var(--accent)] bg-[var(--bg)] px-3.5 py-1.5 text-[13px] text-[var(--text)]"
              />
            ) : (
              <RightClick
                key={c.id}
                actions={[
                  { label: '改名', icon: Pencil, run: () => setNaming(c.id) },
                  { label: '拆掉集合', icon: Trash2, danger: true, run: () => (find.collection_id === c.id && onChange({ collection_id: '' }), act(narralumeApi.dropCollection(c.id).then(() => setToast('集合拆掉了，里面的素材都还在')))) },
                ]}
              >
                <button type="button" aria-pressed={find.collection_id === c.id} onClick={() => onChange({ collection_id: find.collection_id === c.id ? '' : c.id })} className={PILL}>
                  <Folder className="h-3.5 w-3.5" />
                  {c.title}
                  <span className="text-[var(--muted)]">{c.count}</span>
                </button>
              </RightClick>
            ),
          )}
        </div>
      )}
      <div role="group" aria-label="标签" className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={Boolean(find.starred)} onClick={() => onChange({ starred: !find.starred })} className={PILL}>
          <Star className="h-3 w-3" />
          收藏的
        </button>
        {tags.map((x) => (
          <button key={x} type="button" aria-pressed={find.tag === x} onClick={() => onChange({ tag: find.tag === x ? '' : x })} className={PILL}>
            {x}
          </button>
        ))}
      </div>
    </>
  );
};

/** 选中的放进哪个集合，也能当场新建一个。 */
export const PutInCollection: React.FC<{ chosen: string[]; current?: string; onDone: (say: string) => void }> = ({ chosen, current, onDone }) => {
  const cache = useQueryClient();
  const setToast = useStudioStore((s) => s.setToast);
  const [open, setOpen] = useState(false);
  const list = useCollections().data?.items ?? [];
  const run = async (work: () => Promise<string>) => {
    try {
      const say = await work();
      await cache.invalidateQueries({ queryKey: ['assets'] });
      setOpen(false);
      onDone(say);
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const put = (id: string, title: string) => run(async () => (await narralumeApi.putInCollection(id, chosen), `${chosen.length} 个放进了“${title}”`));
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-testid="asset-collect" className={PILL}>
        <FolderPlus className="h-4 w-4" />
        集合
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" sideOffset={12} className="z-50 max-h-[320px] w-[260px] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 text-[13.5px] text-[var(--text)] shadow-2xl">
          <input
            aria-label="新集合的名字"
            placeholder="新建集合，回车放进去"
            onKeyDown={(e) => {
              const title = e.currentTarget.value.trim();
              if (e.key === 'Enter' && title) void run(async () => (await narralumeApi.putInCollection((await narralumeApi.addCollection(title)).id, chosen), `${chosen.length} 个放进了“${title}”`));
            }}
            className="mb-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 placeholder:text-[var(--muted-dim)]"
          />
          {list.map((c) => <Option key={c.id} on={c.id === current} onClick={() => void put(c.id, c.title)}>{c.title}</Option>)}
          {current && (
            <button type="button" onClick={() => void run(async () => (await narralumeApi.takeOutOfCollection(current, chosen), `${chosen.length} 个拿出了这个集合`))} className="w-full rounded-xl px-3 py-2 text-left text-[var(--error)] hover:bg-[var(--surface-hover)]">
              从现在这个集合拿出去
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** AI 看图建议标签：先列出来，不要的点掉，拿不准的默认不贴，点头才贴上。 */
export const SuggestTags: React.FC<{ picked: AssetRecord[]; onDone: () => void }> = ({ picked, onDone }) => {
  const cache = useQueryClient();
  const setToast = useStudioStore((s) => s.setToast);
  const [keep, setKeep] = useState<Record<string, string[]>>({});
  const ask = useMutation({
    mutationFn: () => narralumeApi.suggestTags(picked.map((a) => a.id)),
    onSuccess: ({ items }) => setKeep(Object.fromEntries(items.map((x) => [x.asset_id, x.tags]))),
    onError: (err: Error) => setToast(err.message),
  });
  const save = useMutation({
    mutationFn: async () => {
      for (const [id, tags] of Object.entries(keep)) if (tags.length) await narralumeApi.arrangeAssets([id], { add_tags: tags });
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['assets'] });
      ask.reset();
      onDone();
    },
    onError: (err: Error) => setToast(err.message),
  });
  const flip = (id: string, tag: string) => setKeep((k) => ({ ...k, [id]: k[id].includes(tag) ? k[id].filter((t) => t !== tag) : [...k[id], tag] }));
  return (
    <>
      <button type="button" data-testid="asset-suggest" disabled={ask.isPending || picked.every((a) => a.mime.startsWith('audio/'))} onClick={() => ask.mutate()} className={PILL}>
        {ask.isPending ? <Spin /> : <ScanEye className="h-4 w-4" />}
        {ask.isPending ? '正在看' : 'AI 贴标签'}
      </button>
      <Dialog.Root open={Boolean(ask.data)} onOpenChange={(v) => !v && ask.reset()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/65" />
          <Dialog.Content aria-describedby={undefined} data-testid="suggested" className="fixed left-1/2 top-1/2 z-[61] flex max-h-[84vh] w-[min(720px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
            <Dialog.Title className="px-6 pb-1 pt-5 text-[17px] font-medium">AI 建议的标签</Dialog.Title>
            <p className="px-6 pb-4 text-[13px] text-[var(--muted)]">亮着的会贴上，点一下就不要。它拿不准的默认没选。</p>
            <ul className="min-h-0 flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto px-6">
              {ask.data?.items.map((x) => (
                <li key={x.asset_id} className="flex gap-4 py-4">
                  <img src={`/api/v1/assets/${x.asset_id}/thumbnail`} alt="" className="h-[72px] w-[116px] shrink-0 rounded-lg object-cover" />
                  <div className="min-w-0 space-y-2">
                    <p className="truncate text-[13.5px]">{x.name}</p>
                    <div className="flex flex-wrap gap-2">
                      {[...x.tags, ...x.unsure].map((t) => (
                        <button key={t} type="button" aria-pressed={keep[x.asset_id]?.includes(t) ?? false} onClick={() => flip(x.asset_id, t)} className={PILL}>
                          {t}
                          {x.unsure.includes(t) && <span className="text-[var(--muted)]">拿不准</span>}
                        </button>
                      ))}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2.5 p-5">
              <Dialog.Close className={PILL}>都不要</Dialog.Close>
              <button type="button" disabled={save.isPending} onClick={() => save.mutate()} className={PRIMARY}>
                {save.isPending && <Spin />}
                贴上
              </button>
            </div>
            <Dialog.Close aria-label="关闭" className="absolute right-4 top-4 rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
};
