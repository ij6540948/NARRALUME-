import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Search, Sparkles, X } from 'lucide-react';
import { useDropzone } from 'react-dropzone';

import { AvatarConsentCard } from '@/components/AvatarConsentCard';
import { Frame } from '@/components/Frame';
import { StageKit } from '@/components/StageKit';
import { StudioSelect, StudioSlider } from '@/components/StudioControls';
import { Mic } from '@/components/Voice';
import { narralumeApi } from '@/lib/api';
import type { CastKind, CastOptions } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { CastStudio } from './CastStudio';
import { Choice, Option, PILL, PRIMARY, Spin } from './ui';

/** 说一句它是什么样的，或者放一张照片，就能开始做。 */
const Maker: React.FC<{ options: CastOptions; kind: CastKind; onMade: (id: string) => void }> = ({ options, kind, onMade }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const about = options.kinds.find((k) => k.id === kind)!;
  const [text, setText] = useState('');
  const [look, setLook] = useState(options.default_look);
  const [photos, setPhotos] = useState<string[]>([]);
  const [age, setAge] = useState(28);
  const [gender, setGender] = useState<'female' | 'male'>('female');
  const [busy, setBusy] = useState(false);
  const attempt = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const drop = useDropzone({
    accept: { 'image/*': [] },
    noClick: true,
    noKeyboard: true,
    onDrop: (files) =>
      void attempt(async () => {
        for (const f of files) {
          const added = (await narralumeApi.uploadAssetFile(f, undefined, { rightsBasis: 'owned' })) as unknown as { id: string };
          setPhotos((now) => [...now, added.id].slice(-4));
        }
      }),
  });
  const onlyPhoto = kind === 'character' && photos.length > 0 && !text.trim();
  return (
    <form
      {...drop.getRootProps()}
      onSubmit={(e) => {
        e.preventDefault();
        void attempt(async () => onMade((await narralumeApi.createCast({ kind, description: text, photo_ids: photos, look, age, gender })).id));
      }}
      data-speak
      className={`mx-auto max-w-[820px] space-y-3 rounded-3xl border bg-[var(--surface)] p-5 focus-within:border-[var(--accent)] ${drop.isDragActive ? 'border-[var(--accent)]' : 'border-[var(--border)]'}`}
    >
      <input {...drop.getInputProps()} data-testid="cast-photo" />
      <textarea data-testid="cast-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label={`${about.name}是什么样的`} placeholder={about.hint} className="w-full resize-none bg-transparent text-[15.5px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
      {photos.length > 0 && (
        <ul className="flex flex-wrap gap-2.5">
          {photos.map((id) => (
            <li key={id} className="relative">
              <img src={`/api/v1/assets/${id}/thumbnail`} alt="参考照片" className="h-20 w-16 rounded-xl object-cover" />
              <button type="button" aria-label="拿掉这张" onClick={() => setPhotos(photos.filter((p) => p !== id))} className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white">
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Mic />
        <button type="button" onClick={drop.open} className={PILL}>
          <ImagePlus className="h-4 w-4" />
          {kind === 'character' ? '照着照片做' : '放参考图'}
        </button>
        <Choice label="画风" value={options.looks.find((l) => l.id === look)!.name}>
          {(close) =>
            options.looks.map((l) => (
              <Option key={l.id} on={l.id === look} onClick={() => (setLook(l.id), close())}>
                {l.name}
              </Option>
            ))
          }
        </Choice>
        {onlyPhoto && (
          <Choice label="照片里的人" value={`${gender === 'female' ? '女' : '男'}，${age} 岁`}>
            {() => (
              <div className="space-y-3 p-2">
                <div className="flex gap-2">
                  {(['female', 'male'] as const).map((g) => (
                    <button key={g} type="button" aria-pressed={gender === g} onClick={() => setGender(g)} className={`${PILL} flex-1 justify-center`}>
                      {g === 'female' ? '女' : '男'}
                    </button>
                  ))}
                </div>
                <div className="space-y-2 text-[12.5px] text-[var(--muted)]">
                  <span>大约 {age} 岁</span>
                  <StudioSlider ariaLabel="年龄" min={3} max={90} step={1} value={age} onValueChange={setAge} />
                </div>
              </div>
            )}
          </Choice>
        )}
        <StageKit stage={`cast_${kind}`} className={PILL} />
        <StageKit stage="image.generate" className={PILL} />
        <button type="submit" data-testid="cast-make" disabled={busy || !(text.trim() || (kind === 'character' && photos.length))} className={`${PRIMARY} ml-auto`}>
          {busy ? <Spin /> : <Sparkles className="h-4 w-4" />}
          做出来看看
        </button>
      </div>
    </form>
  );
};

/** 造型室：角色、场景、道具在这里做好，哪部片子都能用。 */
export const CastRoom: React.FC<{ kind: CastKind; first?: string; onKind: (kind: CastKind) => void }> = ({ kind, first = '', onKind }) => {
  const cache = useQueryClient();
  const { data: options, error } = useQuery({ queryKey: ['cast-options'], queryFn: narralumeApi.castOptions, staleTime: Infinity });
  const list = useQuery({ queryKey: ['cast', kind], queryFn: () => narralumeApi.listCast(kind) });
  const [open, setOpen] = useState(first);
  const [query, setQuery] = useState('');
  const [consentCastId, setConsentCastId] = useState('');
  if (error) return <p role="alert">{(error as Error).message}</p>;
  if (!options) return <Spin className="mx-auto h-5 w-5" />;
  const all = list.data?.items ?? [];
  const activeConsentCast = kind === 'character' ? (all.find((c) => c.id === consentCastId) ?? all[0] ?? null) : null;
  const shown = all.filter((c) => [c.name, ...c.tags].some((x) => x.includes(query.trim())));
  const shape = kind === 'character' ? 'aspect-[3/4]' : kind === 'scene' ? 'aspect-video' : 'aspect-square';
  return (
    <div className="space-y-8">
      <div role="group" aria-label="做什么" className="flex justify-center gap-2">
        {options.kinds.map((k) => (
          <button key={k.id} type="button" data-testid={`cast-${k.id}`} aria-pressed={kind === k.id} onClick={() => onKind(k.id)} className={PILL}>
            {k.name}
          </button>
        ))}
      </div>
      <Maker key={kind} options={options} kind={kind} onMade={setOpen} />
      {all.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-[16px] font-semibold text-[var(--text)]">做好的{options.kinds.find((k) => k.id === kind)!.name}</h2>
            <label className="relative w-[220px]">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted-dim)]" />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="按名字或标签找" placeholder="按名字或标签找" className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-10 pr-4 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
            </label>
          </div>
          <ul className={`grid gap-x-5 gap-y-6 ${kind === 'scene' ? 'grid-cols-2 xl:grid-cols-4' : 'grid-cols-2 md:grid-cols-4 xl:grid-cols-6'}`}>
            {shown.map((c) => (
              <li key={c.id}>
                <button type="button" data-testid="cast-card" onClick={() => setOpen(c.id)} className="group block w-full text-left">
                  <Frame src={c.cover && `/api/v1/assets/${c.cover}/content`} alt={c.name} empty={c.designed ? '还没画出来' : '还没设计好'} className={`${shape} w-full rounded-2xl border border-[var(--border-subtle)] object-cover object-top group-hover:border-[var(--accent)]`} />
                  <span className="mt-2.5 block truncate text-[14px] font-medium text-[var(--text)]">{c.name || '还没起名'}</span>
                  <span className="mt-0.5 block truncate text-[12.5px] text-[var(--muted)]">{c.tags.join('、') || (c.ready ? '' : '接着做')}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {kind === 'character' && activeConsentCast && (
        <details data-testid="castroom-avatar-consent" className="mx-auto max-w-[920px] rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <summary className="cursor-pointer select-none text-[14px] font-semibold text-[var(--text)]">
            数字分身授权与样片审查（按角色单独登记）
          </summary>
          <div className="mt-4 space-y-3">
            {all.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <span className="text-[var(--muted)]">选择角色</span>
                <StudioSelect
                  ariaLabel="选择数字分身角色"
                  testId="castroom-consent-select"
                  value={activeConsentCast.id}
                  onValueChange={setConsentCastId}
                  options={all.map((c) => ({ value: c.id, label: c.name || '未命名角色' }))}
                  className="min-w-[180px]"
                />
              </div>
            )}
            <AvatarConsentCard
              castId={activeConsentCast.id}
              castName={activeConsentCast.name}
              sampleCandidates={activeConsentCast.cover ? [activeConsentCast.cover] : []}
            />
          </div>
        </details>
      )}
      {open && (
        <CastStudio
          key={open}
          id={open}
          options={options}
          onClose={() => {
            setOpen('');
            void cache.invalidateQueries({ queryKey: ['cast'] });
          }}
        />
      )}
    </div>
  );
};
