import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, Gauge, Mic, Music, Plus, SlidersHorizontal, Sparkles, Speech, Trash2, Upload, Volume2, WandSparkles } from 'lucide-react';

import { Frame } from '@/components/Frame';
import { jobText } from '@/components/RunPanel';
import { StageKit } from '@/components/StageKit';
import { Waveform } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import { formatSeconds } from '@/lib/time';
import type { AssetRecord, JobRecord, OwnSound, ProjectRecord, SoundLine, SoundPerson, SoundShot } from '@/lib/types';
import { Choice, Option, PILL, PRIMARY, Spin } from '@/pages/media/ui';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const content = (id: string) => `/api/v1/assets/${id}/content`;
const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const CELL = 'min-w-0 rounded-lg border border-transparent bg-transparent px-2 py-1 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)] hover:border-[var(--border-subtle)] focus:border-[var(--accent)] focus:bg-[var(--surface)]';
const ICON = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] disabled:opacity-40';
const GHOST_TOOL = 'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] disabled:opacity-40';
const KIT_BTN = 'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--surface-well)] px-2.5 text-[12px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)]';
const OWN: Array<[OwnSound, string, string]> = [
  ['keep', '留着', '镜头自己带的声音照常放'],
  ['low', '调小', '压到配音和音乐下面'],
  ['off', '关掉', '只听配音、音效和音乐'],
];
const AUDIO_POST_TOOLS = [
  { id: 'voices', label: '人声分离', hint: '把人声与背景伴奏拆成独立音轨', icon: SlidersHorizontal },
  { id: 'denoise', label: '降噪', hint: '清除风声、电流声与环境底噪', icon: WandSparkles },
  { id: 'loudness', label: '响度校准', hint: '按短视频、电视影院或播客标准校准响度', icon: Gauge },
  { id: 'rework', label: '音乐改风格', hint: '保留旋律并改编为另一种编曲风格', icon: Music },
] as const;
const busy = (j: JobRecord | null) => Boolean(j && !JOB_ENDED.includes(j.state));

/** 正在做的转圈，没做成的说原因。 */
const Doing: React.FC<{ job: JobRecord | null }> = ({ job }) =>
  job && (
    <span className={`flex min-w-0 items-center gap-1.5 text-[12px] ${job.state === 'failed' ? 'text-[var(--error)]' : 'text-[var(--muted)]'}`}>
      {busy(job) && <Spin className="h-3 w-3" />}
      <span className="truncate" title={job.wait_reason ?? undefined}>{job.state === 'failed' ? job.wait_reason || '没做成，再试一次' : jobText(job)}</span>
    </span>
  );

/** 一部片的声音：顶部单排专业声音台工具栏，左逐镜对白与音效轨，右角色音色与全片配乐检视器。 */
export const SoundDesk: React.FC<{ project: ProjectRecord; showStageKits?: boolean }> = ({ project, showStageKits = false }) => {
  const { id } = project;
  const cache = useQueryClient();
  const { setToast, selectProject, setTouching } = useStudioStore();
  const key = ['sound', id];
  const desk = useQuery({
    queryKey: key,
    queryFn: () => narralumeApi.sound(id),
    refetchInterval: ({ state: { data: d } }) => (d && [d.music_job, ...d.people.map((p) => p.job), ...d.shots.flatMap((s) => [s.foley_job, s.lips_job, s.hear_job, ...s.lines.map((l) => l.job)])].some(busy) ? 2500 : false),
  });
  const act = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: key });
      void selectProject(id);
    },
    onError: (err: Error) => setToast(err.message),
  });
  const run = (work: () => Promise<unknown>) => act.mutate(work);
  const send = (what: Parameters<typeof narralumeApi.soundDo>[1], body: Record<string, unknown>) => run(() => narralumeApi.soundDo(id, what, body));

  /** 本机的录音或音乐先进素材库。 */
  const upload = async (file: File) => ((await narralumeApi.uploadAssetFile(file, id, { rightsBasis: 'owned' })) as unknown as AssetRecord).id;

  if (!desk.data) return <p className="surface-card flex items-center justify-center gap-2 p-10 text-[13.5px] text-[var(--muted)]">{desk.error ? desk.error.message : <><Spin />正在打开声音</>}</p>;
  const { people, shots, music, music_job, tunes, consent, languages, ready } = desk.data;
  const left = shots.flatMap((s) => s.lines).filter((l) => !l.say && !busy(l.job)).length;
  const voicing = shots.flatMap((s) => s.lines).filter((l) => busy(l.job)).length;
  const scoring = shots.filter((s) => busy(s.foley_job)).length;
  const silent = shots.filter((s) => s.film && !s.foley && !busy(s.foley_job)).map((s) => s.id);
  const firstVoiceId = shots.flatMap((s) => s.lines).find((l) => l.say?.asset_id)?.say?.asset_id ?? '';
  const firstFoleyId = shots.find((s) => s.foley?.asset_id)?.foley?.asset_id ?? '';
  const firstPersonVoiceId = people.find((p) => p.asset_id)?.asset_id ?? '';
  const filmAssetId = project.settings.film?.asset_id ?? '';

  const openAudioPostTool = (toolId: (typeof AUDIO_POST_TOOLS)[number]['id'], label: string) => {
    const pickAudio = (...ids: Array<string | null | undefined>) => {
      const hit = ids.find((x): x is string => Boolean(x));
      return hit ? { id: hit, mime: 'audio/wav' } : null;
    };
    const filmRef = filmAssetId ? { id: filmAssetId, mime: 'video/mp4' } : null;
    const asset =
      toolId === 'rework'
        ? pickAudio(music?.asset_id)
        : toolId === 'voices'
          ? pickAudio(music?.asset_id) ?? filmRef ?? pickAudio(firstVoiceId)
          : toolId === 'loudness'
            ? filmRef ?? pickAudio(music?.asset_id, firstVoiceId)
            : pickAudio(firstVoiceId, firstFoleyId, firstPersonVoiceId) ?? filmRef ?? pickAudio(music?.asset_id);
    setTouching({ title: `${project.title}：${label}`, assets: asset ? [asset] : [], projectId: id, focusTool: toolId, focusGroup: '声音和文字' });
  };

  return (
    <div data-testid="sound-desk" className="space-y-4">
      <header data-testid="sound-desk-touchup-strip" className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {showStageKits ? (
            ['audio.tts', 'audio.sfx', 'audio.music'].map((stage) => (
              <StageKit key={stage} stage={stage} projectId={id} className={KIT_BTN} />
            ))
          ) : (
            <h2 className="text-[14.5px] font-semibold text-[var(--text)]">声音与配乐台</h2>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {AUDIO_POST_TOOLS.map(({ id: toolId, label, hint, icon: Icon }) => (
            <button key={toolId} type="button" data-testid={`sound-touchup-${toolId}`} title={hint} onClick={() => openAudioPostTool(toolId, label)} className={GHOST_TOOL}>
              <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
          <button type="button" data-testid="foley-all" disabled={!silent.length || act.isPending} onClick={() => send('foley', { shot_ids: silent })} className={`${PILL} h-8 text-[12px]`}>
            <AudioLines className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
            <span>{silent.length ? `给 ${silent.length} 个镜头配音效` : scoring ? `正在给 ${scoring} 个镜头配` : shots.some((s) => s.film) ? '音效都配好了' : '出片后配音效'}</span>
          </button>
          <button type="button" data-testid="speak-all" disabled={!left || act.isPending} onClick={() => send('speak', {})} className="btn-iris flex h-8 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12.5px] font-medium disabled:opacity-50">
            <Mic className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{left ? `配 ${left} 句对白` : voicing ? `正在配 ${voicing} 句` : '对白都配好了'}</span>
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className="surface-card min-w-0 overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3">
            <h2 className="text-[14.5px] font-semibold text-[var(--text)]">对白与音效轨</h2>
            <span className="metric-num text-[12px] text-[var(--muted)]">{shots.length} 个镜头</span>
          </div>
          {!(ready.speech && ready.foley) && (
            <p className="border-b border-[var(--border-subtle)] bg-[var(--surface-well)]/60 px-5 py-2 text-[12px] text-[var(--muted)]">
              {[!ready.speech && '配音', !ready.foley && '音效'].filter(Boolean).join('和')}要等有显卡的电脑上线，现在点了会先排着。
            </p>
          )}
          <ul className="divide-y divide-[var(--border-subtle)]">
            {shots.map((s) => (
              <ShotSound key={s.id} shot={s} people={people} languages={languages} send={send} onLine={(line) => run(() => narralumeApi.soundLine(id, { shot_id: s.id, ...line }))} />
            ))}
            {!shots.length && <li className="p-10 text-center text-[13.5px] text-[var(--muted)]">还没有镜头，先到“分镜”排好。</li>}
          </ul>
        </section>

        <aside className="surface-card divide-y divide-[var(--border-subtle)] overflow-hidden">
          <section className="space-y-3 p-4">
            <h2 className="text-[14.5px] font-semibold text-[var(--text)]">人物的声音</h2>
            <div className="space-y-2.5">
              {people.map((p) => (
                <Voice key={p.name} person={p} consent={consent} onSay={(say) => send('voices', { who: p.name, say })} onFile={(file, kind) => run(async () => narralumeApi.soundDo(id, 'voices', { who: p.name, asset_id: await upload(file), consent: kind }))} />
              ))}
            </div>
            {!people.length && <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">对白前面写上是谁说的，这里就能给每个人定声音。</p>}
          </section>
          <Score key={music?.asset_id ?? ''} projectId={id} music={music} job={music_job} tunes={tunes} ready={ready.music} pending={act.isPending} send={send} onFile={(file) => run(async () => narralumeApi.soundDo(id, 'music', { asset_id: await upload(file) }))} onNone={() => run(() => narralumeApi.soundNoMusic(id))} />
        </aside>
      </div>
    </div>
  );
};

type Send = (what: 'voices' | 'speak' | 'foley' | 'lips' | 'hear' | 'music' | 'original', body: Record<string, unknown>) => void;
type LineEdit = { index: number; text: string; who?: string; how?: string; at?: number };

const ShotSound: React.FC<{ shot: SoundShot; people: SoundPerson[]; languages: Array<{ id: string; name: string }>; send: Send; onLine: (line: LineEdit) => void }> = ({ shot, people, languages, send, onLine }) => {
  const [adding, setAdding] = useState(false);
  const [want, setWant] = useState('');
  const own = OWN.find(([k]) => k === shot.own_sound)!;
  return (
    <li data-testid="sound-shot" className="flex flex-col gap-4 px-5 py-4 sm:flex-row">
      <div className="w-40 shrink-0 space-y-1.5">
        <Frame src={shot.preview_url} alt={shot.title} className="aspect-video w-full rounded-lg object-cover" />
        <p className="truncate text-[12.5px] text-[var(--muted)]" title={shot.title}>
          {shot.number}. {shot.title}
        </p>
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {shot.lines.map((l) => (
          <LineRow key={`${l.index}-${l.text}-${l.who}-${l.how}-${l.at}`} line={l} people={people} onSave={onLine} onSpeak={() => send('speak', { items: [[shot.id, l.index]] })} />
        ))}
        {adding && <LineRow line={{ index: shot.lines.length, text: '', at: 0, seconds: 1, over: 0, job: null }} people={people} onSave={(l) => (setAdding(false), l.text && onLine({ ...l, at: undefined }))} fresh />}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button type="button" onClick={() => setAdding(true)} className={PILL}>
            <Plus className="h-3.5 w-3.5" />
            加一句
          </button>
          <Choice label="原声" value={own[1]}>
            {(close) => OWN.map(([k, name, hint]) => <Option key={k} on={k === shot.own_sound} hint={hint} onClick={() => (send('original', { shot_ids: [shot.id], keep: k }), close())}>{name}</Option>)}
          </Choice>
          <Choice label="音效" value={busy(shot.foley_job) ? '正在配' : shot.foley ? '已配' : '没有'} wide>
            {(close) => (
              <div className="space-y-2.5 p-2">
                <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">{shot.film ? '照着画面里的动作配声音。想突出什么可以写一句，不写也行。' : '这个镜头还没有视频，出片以后才能照着画面配。'}</p>
                <input value={want} onChange={(e) => setWant(e.target.value)} aria-label="想突出什么声音" placeholder="比如：木桨划水，远处有狗叫" className={FIELD} />
                <div className="flex justify-end gap-2">
                  {shot.foley && <button type="button" onClick={() => (send('original', { shot_ids: [shot.id], keep: shot.own_sound, foley: false }), close())} className={PILL}>拿掉</button>}
                  <button type="button" disabled={!shot.film || busy(shot.foley_job)} onClick={() => (send('foley', { shot_ids: [shot.id], text: want }), close())} className={PRIMARY}>{shot.foley ? '换一版' : '配音效'}</button>
                </div>
              </div>
            )}
          </Choice>
          {shot.foley && (
            <div className="min-w-[180px] max-w-[260px] flex-1">
              <Waveform url={content(shot.foley.asset_id)} label={`镜头 ${shot.number} 的音效`} compact height={24} />
            </div>
          )}
          {shot.film && shot.voiced && (
            <button type="button" data-testid="lips" title="照配好的对白改嘴型。画面里只有一个人露脸时效果最好" disabled={busy(shot.lips_job) || shot.lips} onClick={() => send('lips', { shot_ids: [shot.id] })} className={PILL}>
              {busy(shot.lips_job) ? <Spin className="h-3.5 w-3.5" /> : <Speech className="h-3.5 w-3.5" />}
              {shot.lips ? '口型对好了' : '对口型'}
            </button>
          )}
          {shot.film && !shot.lines.length && (
            <Choice label="听出台词" value={busy(shot.hear_job) ? '正在听' : '说的是'}>
              {(close) => languages.map((l) => <Option key={l.id} on={false} disabled={busy(shot.hear_job)} onClick={() => (send('hear', { shot_id: shot.id, language: l.id }), close())}>{l.name}</Option>)}
            </Choice>
          )}
          {shot.lips_off && !busy(shot.lips_job) && <span className="text-[12px] text-[var(--warning)]">嘴型可能没跟上声音，{shot.lips_off}</span>}
          <Doing job={shot.foley_job} />
          <Doing job={shot.lips_job} />
          <Doing job={shot.hear_job} />
        </div>
      </div>
    </li>
  );
};

/** 一句对白：谁说的、说什么、什么语气。离开这一行就存。 */
const LineRow: React.FC<{ line: SoundLine; people: SoundPerson[]; onSave: (line: LineEdit) => void; onSpeak?: () => void; fresh?: boolean }> = ({ line, people, onSave, onSpeak, fresh }) => {
  const [now, setNow] = useState({ text: line.text, who: line.who ?? '', how: line.how ?? '', at: String(Number(line.at.toFixed(1))) });
  const set = (patch: Partial<typeof now>) => setNow({ ...now, ...patch });
  const save = () => {
    const at = Number(now.at);
    const same = now.text.trim() === line.text && now.who.trim() === (line.who ?? '') && now.how.trim() === (line.how ?? '') && Math.abs(at - line.at) < 0.06;
    if (fresh || (!same && now.text.trim())) onSave({ index: line.index, text: now.text, who: now.who, how: now.how, at: Number.isFinite(at) ? at : line.at });
  };
  return (
    <div data-testid="sound-line" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && save()} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLElement).blur()} className="rounded-xl bg-[var(--surface-well)]/75 px-2.5 py-1.5 transition-colors hover:bg-[var(--surface-well)]">
      <div className="flex items-center gap-1">
        <Volume2 aria-hidden="true" className="mx-1.5 h-3.5 w-3.5 shrink-0 text-[var(--muted-dim)]" />
        <input list="sound-people" value={now.who} onChange={(e) => set({ who: e.target.value })} aria-label="谁说的" placeholder="谁说的" className={`${CELL} w-20 font-medium !text-[var(--accent)]`} />
        <input autoFocus={fresh} value={now.text} onChange={(e) => set({ text: e.target.value })} aria-label="说什么" placeholder="说什么" className={`${CELL} flex-1`} />
        {onSpeak && (
          <button type="button" disabled={busy(line.job)} onClick={onSpeak} className={GHOST_TOOL}>
            {busy(line.job) ? <Spin className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>{line.say ? '再念一遍' : '配音'}</span>
          </button>
        )}
        {!fresh && (
          <button type="button" aria-label={`删掉“${line.text}”`} onClick={() => onSave({ index: line.index, text: '' })} className={ICON}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      {line.say && (
        <div className="py-1 pl-8 pr-2">
          <Waveform url={content(line.say.asset_id)} label={`“${line.text}”`} compact height={26} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 pl-8 text-[12px] text-[var(--muted)]">
        <input value={now.how} onChange={(e) => set({ how: e.target.value })} aria-label="什么语气" placeholder="什么语气？比如：压低声音，有点急" className={`${CELL} flex-1 !py-0.5 !text-[12px] !text-[var(--muted)]`} />
        {!fresh && (
          <label className="flex items-center">
            第
            <input inputMode="decimal" value={now.at} onChange={(e) => set({ at: e.target.value })} aria-label="第几秒开始说" className={`${CELL} metric-num w-12 !px-1 !py-0.5 text-center !text-[12px]`} />
            秒开始
          </label>
        )}
        {line.say && <span className="metric-num">念了 {formatSeconds(line.say.seconds)}</span>}
        {line.over > 0 && <span className="text-[var(--warning)]">长了 {line.over} 秒，删几个字或把镜头拉长</span>}
        <Doing job={line.job} />
      </div>
      <datalist id="sound-people">{people.map((p) => <option key={p.name} value={p.name} />)}</datalist>
    </div>
  );
};

/** 给一个人定声音：写一句样子让 AI 造，或者用一段录音，用录音要说清是谁的。 */
const Voice: React.FC<{ person: SoundPerson; consent: Array<{ id: string; name: string }>; onSay: (say: string) => void; onFile: (file: File, consent: string) => void }> = ({ person, consent, onSay, onFile }) => {
  const [say, setSay] = useState(person.say ?? '');
  const [kind, setKind] = useState('');
  return (
    <div data-testid="sound-voice" className="space-y-2 rounded-xl bg-[var(--surface-well)]/70 p-3">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-[var(--text)]">{person.name}</span>
        <Choice label="声音" value={person.asset_id ? '换一个' : '还没定'} wide>
          {(close) => (
            <div className="space-y-4 p-2">
              <div className="space-y-2">
                <textarea rows={2} value={say} onChange={(e) => setSay(e.target.value)} aria-label={`${person.name}的声音是什么样的`} placeholder="什么样的声音？比如：六十岁男声，沙哑，慢" className={`${FIELD} resize-none`} />
                <button type="button" disabled={!say.trim()} onClick={() => (onSay(say), close())} className={`${PRIMARY} w-full`}>
                  <Sparkles className="h-4 w-4" />
                  造一个声音
                </button>
              </div>
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                <p className="text-[12.5px] text-[var(--muted)]">或者照一段录音学，五到十五秒，只有一个人说话最好。这段录音：</p>
                <div className="flex flex-wrap gap-1.5">
                  {consent.map((c) => <button key={c.id} type="button" aria-pressed={kind === c.id} onClick={() => setKind(c.id)} className={PILL}>{c.name}</button>)}
                </div>
                <label className={`${PILL} w-fit ${kind ? 'cursor-pointer focus-within:border-[var(--accent)]' : 'opacity-45'}`}>
                  <Upload className="h-3.5 w-3.5" />
                  {kind ? '选录音' : '先选上面一项'}
                  <input type="file" accept="audio/*" disabled={!kind} className="sr-only" onChange={(e) => e.target.files?.[0] && (onFile(e.target.files[0], kind), close())} />
                </label>
              </div>
            </div>
          )}
        </Choice>
      </div>
      {person.asset_id && <Waveform url={content(person.asset_id)} label={`${person.name}的声音`} compact height={32} />}
      {person.consent && <p className="text-[12px] text-[var(--muted)]">{consent.find((c) => c.id === person.consent!.kind)?.name}</p>}
      <Doing job={person.job} />
    </div>
  );
};

/** 整片的配乐：AI 照剧情想，或者自己写；说话时音乐自动让路。 */
const Score: React.FC<{ projectId: string; music: { asset_id: string; tags: string } | null; job: JobRecord | null; tunes: Array<{ asset_id: string; tags: string }>; ready: boolean; pending: boolean; send: Send; onFile: (file: File) => void; onNone: () => void }> = ({ projectId, music, job, tunes, ready, pending, send, onFile, onNone }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [text, setText] = useState('');
  const [lyrics, setLyrics] = useState<string | null>(null);
  const idea = useMutation({ mutationFn: () => narralumeApi.soundIdea(projectId, text), onSuccess: (r) => setText(r.text), onError: (err: Error) => setToast(err.message) });
  const others = tunes.filter((t) => t.asset_id !== music?.asset_id);
  return (
    <section data-testid="sound-music" className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[14.5px] font-semibold text-[var(--text)]">配乐</h2>
        {music && <button type="button" onClick={onNone} className={GHOST_TOOL}>不要配乐</button>}
      </div>
      {music && (
        <div className="space-y-1.5 rounded-xl bg-[var(--accent-soft)] p-3">
          <Waveform url={content(music.asset_id)} label="配乐" height={36} />
          <p className="line-clamp-2 text-[12px] text-[var(--muted)]" title={music.tags}>{music.tags}</p>
        </div>
      )}
      <Doing job={job} />
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="想要什么样的音乐" placeholder="想要什么样的音乐？不知道就让 AI 照剧情想" className={`${FIELD} resize-none`} />
      {lyrics === null ? <button type="button" onClick={() => setLyrics('')} className="text-[12px] text-[var(--muted)] transition-colors hover:text-[var(--text)]">要有人唱？加上歌词</button> : <textarea autoFocus rows={4} value={lyrics} onChange={(e) => setLyrics(e.target.value)} aria-label="歌词" placeholder="一行一句歌词" className={`${FIELD} resize-none`} />}
      <div className="flex gap-2">
        <button type="button" disabled={idea.isPending} onClick={() => idea.mutate()} className={PILL}>
          {idea.isPending ? <Spin className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{idea.isPending ? '正在想' : '让 AI 想'}</span>
        </button>
        <button type="button" data-testid="make-music" disabled={!text.trim() || busy(job) || pending} onClick={() => send('music', { text, lyrics: lyrics ?? '' })} className={`${PRIMARY} flex-1`}>
          <Music className="h-4 w-4" aria-hidden="true" />
          <span>{music ? '再写一段' : '写一段'}</span>
        </button>
      </div>
      <label className={`${PILL} w-fit cursor-pointer focus-within:border-[var(--accent)]`}>
        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
        <span>用我的音乐</span>
        <input type="file" accept="audio/*" className="sr-only" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
      </label>
      {!ready && <p className="text-[12px] text-[var(--muted)]">写音乐要等有显卡的电脑上线，现在点了会先排着。</p>}
      {others.map((t) => (
        <div key={t.asset_id} className="space-y-1.5 rounded-xl bg-[var(--surface-well)]/70 p-2.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--muted)]" title={t.tags}>{t.tags}</span>
            <button type="button" onClick={() => send('music', { asset_id: t.asset_id })} className={GHOST_TOOL}>用这段</button>
          </div>
          <Waveform url={content(t.asset_id)} label={`“${t.tags}”`} compact height={24} />
        </div>
      ))}
      <p className="text-[12px] leading-relaxed text-[var(--muted)]">有人说话时，音乐会自动小下去，说完再回来。</p>
    </section>
  );
};
