import React, { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Loader2, Upload } from 'lucide-react';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { KitItem, LoraFound } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const PLAIN = 'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const MAIN = 'btn-iris flex items-center gap-2 rounded-full px-5 py-2 text-[13px] font-medium disabled:opacity-50';

const Strength: React.FC<{ value: number; onChange: (v: number) => void }> = ({ value, onChange }) => (
  <label className="block space-y-1.5 text-[13px]">
    <span className="flex justify-between text-[var(--muted)]">
      用多重
      <output className="tabular-nums text-[var(--text)]">{Math.round(value * 100)}%</output>
    </span>
    <input type="range" min={0.1} max={1.5} step={0.05} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
    <span className="flex justify-between text-[12px] text-[var(--muted)]">
      <span>淡淡一点</span>
      <span>很浓</span>
    </span>
  </label>
);

/** 导入自己的画风或人物模型：贴链接，或者从本机选文件。先给你看是什么，再存。 */
export const LoraImport: React.FC<{ stage: string; onDone: (id: string) => void }> = ({ stage, onDone }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [link, setLink] = useState('');
  const [found, setFound] = useState<(LoraFound & { asset_id?: string }) | null>(null);
  const [draft, setDraft] = useState({ name: '', family: '', words: '', sha256: '', strength: 0.8 });
  const file = useRef<HTMLInputElement>(null);
  const show = (f: LoraFound & { asset_id?: string }) => {
    setFound(f);
    setDraft({ name: f.name, family: f.family, words: f.words, sha256: f.files[0]?.sha256 ?? '', strength: 0.8 });
  };
  const onError = (err: Error) => setToast(err.message);
  const look = useMutation({ mutationFn: () => narralumeApi.lookAtModel(link), onSuccess: show, onError });
  const send = useMutation({
    mutationFn: async (picked: File) => {
      const asset = await narralumeApi.uploadAssetFile(picked);
      return { name: picked.name.replace(/\.safetensors$/, ''), base: '', words: '', family: '', page: '', files: [], asset_id: asset.id, families: await narralumeApi.loraFamilies() };
    },
    onSuccess: show,
    onError,
  });
  const keep = useMutation({ mutationFn: () => narralumeApi.importModel({ stage, ...draft, link: found?.asset_id ? '' : link, asset_id: found?.asset_id ?? '' }), onSuccess: (item) => (setFound(null), setLink(''), onDone(item.id)), onError });
  return (
    <div data-testid="lora-import" className="space-y-5 text-[13.5px]">
      <p className="leading-relaxed text-[var(--muted)]">把别人练好的画风、人物模型拿来用。贴 huggingface.co 或 civitai.com 的链接，或者选本机下好的文件。显卡电脑第一次用到时自己下载。</p>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          look.mutate();
        }}
      >
        <input value={link} onChange={(e) => setLink(e.target.value)} aria-label="模型的链接" placeholder="粘贴模型页面的链接" className={FIELD} />
        <button type="submit" disabled={!link.trim() || look.isPending} className={PLAIN}>
          {look.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}
          看看
        </button>
        <button type="button" disabled={send.isPending} onClick={() => file.current?.click()} className={PLAIN}>
          {send.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Upload className="h-3.5 w-3.5" />}
          本机文件
        </button>
        <input ref={file} type="file" hidden accept=".safetensors" data-testid="lora-file" onChange={(e) => (e.target.files?.[0] && send.mutate(e.target.files[0]), (e.target.value = ''))} />
      </form>
      {found && (
        <div data-testid="lora-found" className="space-y-4 border-t border-[var(--border-subtle)] pt-4">
          <label className="block space-y-1.5">
            <span className="block text-[13px] text-[var(--muted)]">叫什么</span>
            <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={FIELD} />
          </label>
          {found.files.length > 1 && (
            <div className="space-y-1.5">
              <span className="block text-[13px] text-[var(--muted)]">要哪个文件</span>
              <StudioSelect ariaLabel="要哪个文件" value={draft.sha256} onValueChange={(sha256) => setDraft({ ...draft, sha256 })} options={found.files.map((f) => ({ value: f.sha256, label: `${f.filename}（${Math.round(f.size / 1048576)} 兆）` }))} />
            </div>
          )}
          <div className="space-y-1.5">
            <span className="block text-[13px] text-[var(--muted)]">给哪个模型用{found.base && `（页面上写的是 ${found.base}）`}</span>
            <StudioSelect ariaLabel="给哪个模型用" value={draft.family} onValueChange={(family) => setDraft({ ...draft, family })} options={found.families.map((f) => ({ value: f.id, label: f.name }))} />
          </div>
          <label className="block space-y-1.5">
            <span className="block text-[13px] text-[var(--muted)]">触发词，用的时候自动加进描述</span>
            <input value={draft.words} onChange={(e) => setDraft({ ...draft, words: e.target.value })} placeholder="没有就空着" className={FIELD} />
          </label>
          <Strength value={draft.strength} onChange={(strength) => setDraft({ ...draft, strength })} />
          <button type="button" disabled={!draft.name.trim() || !draft.family || keep.isPending} onClick={() => keep.mutate()} className={`${MAIN} ml-auto`}>
            存进来
          </button>
        </div>
      )}
    </div>
  );
};

/** 已经存下的一个：改触发词和轻重。 */
export const LoraTune: React.FC<{ item: KitItem; onSaved: () => void }> = ({ item, onSaved }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [words, setWords] = useState(item.lora!.words);
  const [strength, setStrength] = useState(item.lora!.strength);
  const save = useMutation({ mutationFn: () => narralumeApi.editKitItem(item.id, { words, strength }), onSuccess: () => (setToast('存好了'), onSaved()), onError: (err) => setToast(err.message) });
  return (
    <div className="space-y-5 text-[13.5px]">
      <p className="break-all text-[13px] text-[var(--muted)]">
        {item.lora!.filename}
        {item.lora!.page && (
          <a href={item.lora!.page} target="_blank" rel="noreferrer" className="ml-3 text-[var(--accent)] hover:underline">
            打开来源页面
          </a>
        )}
      </p>
      <label className="block space-y-1.5">
        <span className="block text-[13px] text-[var(--muted)]">触发词，用的时候自动加进描述</span>
        <input value={words} onChange={(e) => setWords(e.target.value)} className={FIELD} />
      </label>
      <Strength value={strength} onChange={setStrength} />
      <button type="button" disabled={save.isPending || (words === item.lora!.words && strength === item.lora!.strength)} onClick={() => save.mutate()} className={`${MAIN} ml-auto`}>
        存下来
      </button>
    </div>
  );
};
