import React, { useRef, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Combine, Eye, Replace, Scissors } from 'lucide-react';

import { Frame } from '@/components/Frame';
import { Waveform } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { Eyes, ReferenceAnalysis, ReferenceVideo } from '@/lib/types';
import { Script } from './Script';
import { Choice, Option, PILL, PRIMARY, Spin } from './ui';

/** 拆解分成哪几块看；文件名是拆解工具自己给的。 */
const PARTS = [
  ['shots', '镜头', ''],
  ['script', '剧本', ''],
  ['content', '讲了什么', 'content.md'],
  ['sound', '声音', 'sound.md'],
  ['rhythm', '节奏', 'rhythm.md'],
  ['packaging', '字幕花字', 'packaging.md'],
  ['cast', '人物场景', 'cast.md'],
  ['remake', '怎么重做', 'remake.md'],
] as const;

/** 拆解报告原文，去掉给程序看的开头和打不开的相对链接。 */
const Report: React.FC<{ assetId: string }> = ({ assetId }) => {
  const { data } = useQuery({ queryKey: ['report', assetId], queryFn: async () => (await fetch(`/api/v1/assets/${assetId}/content`)).text(), staleTime: Infinity });
  if (data === undefined) return <Spin />;
  return (
    <div className="report max-h-[46vh] overflow-y-auto pr-2 text-[13.5px] leading-relaxed text-[var(--text)]">
      <Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}>
        {data.replace(/^---[\s\S]*?\n---\n/, '')}
      </Markdown>
    </div>
  );
};

const LOOKS = [
  ['picture', '画面'],
  ['size', '景别'],
  ['move', '运镜'],
  ['light', '光线和质感'],
  ['who', '谁在演'],
  ['emotion', '情绪'],
  ['face', '神态'],
  ['body', '动作'],
  ['voice', '说话的样子'],
  ['remake', '照着重做'],
] as const;

/** 一个镜头的画面、表演、情绪和镜头语言。哪一条不对，点开就改。 */
const ShotLook: React.FC<{ look: Record<string, string>; onSave: (words: Record<string, string>) => Promise<void> }> = ({ look, onSave }) => {
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState('');
  const save = () => {
    const id = editing!;
    setEditing(null);
    if (text.trim() && text !== look[id]) void onSave({ [id]: text.trim() });
  };
  return (
    <dl data-testid="shot-look" className="grid grid-cols-[84px_minmax(0,1fr)] gap-y-1 text-[13.5px] leading-relaxed">
      {LOOKS.filter(([id]) => look[id]).map(([id, label]) => (
        <React.Fragment key={id}>
          <dt className="py-1 text-[var(--muted)]">{label}</dt>
          <dd>
            {editing === id ? (
              <textarea autoFocus aria-label={label} value={text} rows={Math.min(6, Math.ceil(text.length / 34) + 1)} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Escape' && setEditing(null)} className="w-full resize-none rounded-lg border border-[var(--accent)] bg-[var(--bg)] px-2 py-1 text-[var(--text)] focus:outline-none" />
            ) : (
              <button type="button" title="点一下就能改" onClick={() => (setText(look[id]), setEditing(id))} className="w-full rounded-lg px-2 py-1 text-left text-[var(--text)] hover:bg-[var(--surface-raised)]">
                {look[id]}
              </button>
            )}
          </dd>
        </React.Fragment>
      ))}
    </dl>
  );
};

/** 还没看过画面：选谁来看，看完每个镜头才有表演、情绪和镜头语言。 */
const OpenEyes: React.FC<{ onPick: (eyes: Eyes['id']) => Promise<void> }> = ({ onPick }) => {
  const { data } = useQuery({ queryKey: ['eyes'], queryFn: narralumeApi.listEyes });
  const [busy, setBusy] = useState(false);
  return (
    <section data-testid="open-eyes" className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
      <p className="text-[13.5px] text-[var(--text)]">现在只量了切点、节奏和声音。再看一遍画面，才说得出每个镜头的表演、情绪和镜头语言。</p>
      <ul className="space-y-2.5">
        {data?.items.map((e, i) => (
          <li key={e.id} className="flex items-center gap-4">
            <button type="button" data-testid={`eyes-${e.id}`} disabled={!e.ready || busy} onClick={() => (setBusy(true), void onPick(e.id).finally(() => setBusy(false)))} className={i === 0 ? PRIMARY : PILL}>
              <Eye className="h-4 w-4" />让{e.name}看
            </button>
            <span className="text-[13px] text-[var(--muted)]">{e.ready ? e.what : e.why}</span>
          </li>
        ))}
      </ul>
    </section>
  );
};

/** 拆解工具自己没把握的地方：对就点一下，不对就改。没核对过的，写稿时只当猜测。 */
const ToCheck: React.FC<{ items: ReferenceAnalysis['to_check']; fps: number; onSeek: (tick: number) => void; onSure: (tick: number, text: string) => Promise<void> }> = ({ items, fps, onSeek, onSure }) => (
  <details data-testid="to-check" className="border-b border-[var(--border-subtle)] pb-3 text-[13.5px] text-[var(--text)]">
    <summary className="cursor-pointer">有 {items.length} 处拆解没把握，请你核对一下</summary>
    <ul className="mt-3 max-h-[38vh] space-y-2 overflow-y-auto pr-2">
      {items.map((e) => (
        <li key={e.start_tick}>
          <form
            className="flex items-center gap-2.5"
            onSubmit={(ev) => {
              ev.preventDefault();
              void onSure(e.start_tick, String(new FormData(ev.currentTarget).get('text')));
            }}
          >
            <button type="button" title="跳到这里看" onClick={() => onSeek(e.start_tick)} className="timecode shrink-0 text-[12.5px] text-[var(--accent)] hover:underline">
              {(e.start_tick / fps).toFixed(1)} 秒
            </button>
            <input name="text" required defaultValue={e.text} aria-label="这一处的说明" className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5" />
            <span className="shrink-0 text-[12.5px] text-[var(--muted)]">{e.why}</span>
            <button type="submit" className={PILL}>
              核对好了
            </button>
          </form>
        </li>
      ))}
    </ul>
  </details>
);

/** 动作和镜头都留着，只换人、换商品、换场景。别人的公开片子，说明有权用才给换。 */
const Swaps: React.FC<{ item: ReferenceVideo }> = ({ item }) => {
  const { setToast, setTouching } = useStudioStore();
  const cache = useQueryClient();
  const { data } = useQuery({ queryKey: ['viral-options'], queryFn: narralumeApi.viralOptions, staleTime: Infinity });
  const film = item.asset_id && item.mime ? { id: item.asset_id, mime: item.mime } : null;
  if (!data || !film) return null;
  const allowed = data.rights.some((r) => r.id === item.permission);
  const state = async (permission: string) => {
    try {
      await narralumeApi.stateRights(item.id, permission);
      await cache.invalidateQueries({ queryKey: ['references'] });
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  return (
    <div data-testid="swaps" className="flex flex-wrap items-center gap-2">
      <Replace className="h-4 w-4 text-[var(--muted)]" />
      {data.swaps.map((s) => (
        <button key={s.id} type="button" data-testid={`swap-${s.id}`} disabled={!allowed} title={allowed ? '动作和镜头照原片' : '先说明你有权用这条片子'} onClick={() => setTouching({ title: item.title, assets: [film], tool: s.tool, text: s.text })} className={PILL}>
          {s.name}
        </button>
      ))}
      {!allowed && (
        <Choice label="别人的公开片子只能学手法" value="我有权用" wide>
          {(close) => data.rights.map((r) => <Option key={r.id} on={false} onClick={() => (void state(r.id), close())}>{r.name}</Option>)}
        </Choice>
      )}
    </div>
  );
};

/** 播放器、按长短画出来的镜头条和各块拆解，三处跟着同一个时间走。 */
export const Breakdown: React.FC<{ item: ReferenceVideo }> = ({ item }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const video = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState(0);
  const [part, setPart] = useState<(typeof PARTS)[number][0]>('shots');
  const { data } = useQuery({ queryKey: ['analysis', item.id, item.job?.state], queryFn: () => narralumeApi.referenceAnalysis(item.id) });
  if (!data) return <Spin />;
  const [num, den] = data.timebase.split('/').map(Number);
  const fps = num / den;
  const tick = Math.round(at * fps);
  const end = data.shots[data.shots.length - 1]?.end_tick ?? 1;
  const here = Math.max(0, data.shots.findIndex((s) => tick >= s.start_tick && tick < s.end_tick));
  const shot = data.shots[here];
  const note = data.evidence.find((e) => shot && e.start_tick <= shot.start_tick && shot.start_tick < e.end_tick);
  const seek = (t: number) => video.current && (video.current.currentTime = t / fps);
  const edit = async (command: 'split' | 'merge') => {
    try {
      await narralumeApi.editAnalysis(item.id, command, data.revision, { shot_id: shot.shot_id, tick });
      await cache.invalidateQueries({ queryKey: ['analysis', item.id] });
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const describe = async (look: Record<string, string>) => {
    try {
      await narralumeApi.editAnalysis(item.id, 'describe', data.revision, { shot_id: shot.shot_id, look });
      await cache.invalidateQueries({ queryKey: ['analysis', item.id] });
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const sure = async (at: number, text: string) => {
    try {
      const which = data.shots.find((s) => at >= s.start_tick && at < s.end_tick)!;
      await narralumeApi.editAnalysis(item.id, 'confirm', data.revision, { shot_id: which.shot_id, tick: at, text });
      await cache.invalidateQueries({ queryKey: ['analysis', item.id] });
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const openEyes = async (eyes: Eyes['id']) => {
    try {
      await narralumeApi.analyzeReference(item.id, eyes);
      localStorage.setItem('narralume.eyes', eyes);
      setToast('开始看画面了，看完这里会自动换上');
      await cache.invalidateQueries({ queryKey: ['references'] });
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const looking = item.job && item.job.kind.endsWith('.breakdown') && !JOB_ENDED.includes(item.job.state);
  const file = PARTS.find(([id]) => id === part)![2];
  return (
    <div className="space-y-4">
      <video ref={video} controls src={`/api/v1/assets/${item.asset_id}/content`} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)} className="max-h-[52vh] w-full rounded-2xl bg-black" />
      <div data-testid="shot-strip" className="relative flex h-[68px] gap-[3px] overflow-hidden rounded-xl">
        {data.shots.map((s, i) => (
          <button key={s.shot_id} type="button" aria-label={`第 ${i + 1} 个镜头，${((s.end_tick - s.start_tick) / fps).toFixed(1)} 秒`} aria-current={i === here} title={`第 ${i + 1} 个镜头，${((s.end_tick - s.start_tick) / fps).toFixed(1)} 秒`} onClick={() => seek(s.start_tick)} style={{ flexGrow: s.end_tick - s.start_tick }} className={`relative min-w-[6px] basis-0 overflow-hidden rounded-md ${i === here ? 'ring-2 ring-inset ring-[var(--accent)]' : 'opacity-65 hover:opacity-100'}`}>
            <Frame src={s.keyframe_asset_ids[0] && `/api/v1/assets/${s.keyframe_asset_ids[0]}/content`} alt="" empty="" className="h-full w-full object-cover" />
          </button>
        ))}
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-full" style={{ transform: `translateX(${Math.min(100, (tick / end) * 100)}%)` }}>
          <span className="block h-full w-[2px] bg-white" />
        </span>
      </div>
      <Swaps item={item} />
      {data.to_check.length > 0 && <ToCheck items={data.to_check} fps={fps} onSeek={seek} onSure={sure} />}
      <Tabs.Root value={part} onValueChange={(v) => setPart(v as (typeof PARTS)[number][0])}>
        <Tabs.List className="flex gap-1 overflow-x-auto border-b border-[var(--border-subtle)]">
          {PARTS.filter(([, , f]) => !f || data.assets[f]).map(([id, label]) => (
            <Tabs.Trigger key={id} value={id} data-testid={`breakdown-${id}`} className="-mb-px whitespace-nowrap border-b-2 border-transparent px-3 pb-2.5 pt-1 text-[13.5px] text-[var(--muted)] hover:text-[var(--text)] data-[state=active]:border-[var(--accent)] data-[state=active]:font-medium data-[state=active]:text-[var(--text)]">
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>
      {part === 'shots' && shot && (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-[14px] font-medium text-[var(--text)]">
              第 {here + 1} 个镜头，共 {data.shots.length} 个
              <span className="timecode ml-3 text-[12.5px] font-normal text-[var(--muted)]">
                {(shot.start_tick / fps).toFixed(1)} 到 {(shot.end_tick / fps).toFixed(1)} 秒
              </span>
            </p>
            <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">
              {note?.text}
              {note?.method === 'human' && ' 你核对过'}
              {note?.confidence != null && ` 把握 ${Math.round(note.confidence * 100)}%`}
            </p>
            <p className="text-[12.5px] text-[var(--muted)]">
              {item.url ? (
                <a href={item.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-[var(--accent)]">
                  看原片
                </a>
              ) : (
                '自己上传的片子'
              )}
              ，{new Date(item.created_at).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })} 加进来
            </p>
            <p className="pt-2 text-[13px] leading-relaxed text-[var(--muted)]">{data.summary}</p>
          </div>
          <div className="flex gap-2">
            <button type="button" title="在播放到的这一帧切成两个镜头" onClick={() => void edit('split')} className={PILL}>
              <Scissors className="h-3.5 w-3.5" />
              从这里切开
            </button>
            <button type="button" disabled={here >= data.shots.length - 1} title="和后面那个镜头合成一个" onClick={() => void edit('merge')} className={PILL}>
              <Combine className="h-3.5 w-3.5" />
              和下一个合并
            </button>
          </div>
        </div>
      )}
      {part === 'shots' && shot && data.looks[shot.shot_id] && <ShotLook key={shot.shot_id} look={data.looks[shot.shot_id]} onSave={describe} />}
      {part === 'shots' &&
        (looking ? (
          <p data-testid="looking" className="flex items-center gap-2.5 border-t border-[var(--border-subtle)] pt-4 text-[13.5px] text-[var(--muted)]">
            <Spin />
            {item.job?.state === 'WAITING_DEVICE' ? '等能看图的电脑上线' : '正在看画面'}
            <span className="min-w-0 truncate">{item.job?.detail}</span>
          </p>
        ) : (
          Object.keys(data.looks).length === 0 && <OpenEyes onPick={openEyes} />
        ))}
      {part === 'script' && <Script item={item} at={at} onSeek={(seconds) => seek(seconds * fps)} />}
      {part === 'sound' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {(
            [
              ['vocals.wav', '人声'],
              ['music.wav', '配乐'],
            ] as const
          )
            .filter(([f]) => data.assets[f])
            .map(([f, label]) => (
              <figure key={f} className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5">
                <figcaption className="text-[12.5px] text-[var(--muted)]">单独听{label}</figcaption>
                <Waveform url={`/api/v1/assets/${data.assets[f]}/content`} color="#7f8fd8" label={label} height={56} />
              </figure>
            ))}
        </div>
      )}
      {file && data.assets[file] && <Report assetId={data.assets[file]} />}
    </div>
  );
};
