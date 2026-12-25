import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Play, RotateCcw, Scissors, Sparkles, UserCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { StudioSwitch } from '@/components/StudioControls';
import { WordsDub } from '@/components/WordsDub';
import { narralumeApi } from '@/lib/api';
import { formatSeconds } from '@/lib/time';
import type { HighlightClip, TouchupTool, WordLine } from '@/lib/types';
import { Choice, Option, PILL, PRIMARY, Ring, Spin } from '@/pages/media/ui';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

/** 留下的时间段反过来，就是要剪掉的。 */
const outside = (from: number, to: number, end: number) => [[0, from], [to, end]].filter(([a, b]) => b - a > 0.05) as Array<[number, number]>;

/** 看着台词剪：删掉哪句剪掉哪段；或者让 AI 挑几段精彩的，点头再切。 */
export const WordsCut: React.FC<{ tool: TouchupTool; onBack: () => void; onStarted: () => void; onSeek: (from: number, to: number) => void }> = ({ tool, onBack, onStarted, onSeek }) => {
  const { touching, projects, setTouching, setToast, watchRun } = useStudioStore();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const asset = touching!.assets[0];
  const key = ['words', asset.id];
  const { data } = useQuery({ queryKey: key, queryFn: () => narralumeApi.words(asset.id), refetchInterval: (q) => (q.state.data?.job ? 3000 : false) });
  const [gone, setGone] = useState<string[]>([]);
  const [spoken, setSpoken] = useState(0);
  const [again, setAgain] = useState(false);
  const [count, setCount] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [want, setWant] = useState('');
  const [clips, setClips] = useState<Array<HighlightClip & { on: boolean }>>([]);
  const [funMode, setFunMode] = useState<'text' | 'speaker'>('text');
  const [funText, setFunText] = useState('');
  const [funSpeaker, setFunSpeaker] = useState('spk0');
  const [useFunasr, setUseFunasr] = useState(true);
  const lines = data?.lines ?? [];
  /** 一句话拆成一个个能点的字词；没有逐字时间的，整句算一个。 */
  const parts = lines.map((s, i) => (s.words?.length ? s.words : [s]).map((w, n, all) => ({ id: `${i}-${n}`, text: w.text, start: n ? w.start : s.start, end: all[n + 1]?.start ?? s.end })));
  const every = parts.flat();
  const out = every.filter((w) => gone.includes(w.id));
  const end = data?.duration_s ?? lines.at(-1)?.end ?? 0;
  const where = { asset_ids: [asset.id], project_id: touching!.projectId ?? '', shot_id: touching!.shotId ?? '' };
  const failed = { onError: (err: Error) => setToast(err.message) };

  const listen = useMutation({ mutationFn: () => narralumeApi.touchUp({ id: 'transcribe', ...where, shot_id: '', choices: { language: spoken } }), onSuccess: () => (setAgain(false), setGone([]), setClips([]), cache.invalidateQueries({ queryKey: key })), ...failed });
  const pick = useMutation({
    mutationFn: () => narralumeApi.highlights({ asset_id: asset.id, count: count || data!.ask.count[0], seconds: seconds || data!.ask.seconds[1], want }),
    onSuccess: (r) => setClips(r.clips.map((c) => ({ ...c, on: true }))),
    ...failed,
  });
  const cut = useMutation({
    mutationFn: async () => {
      if (tool.words === 'drop') return void (await narralumeApi.touchUp({ id: tool.id, ...where, cuts: out.map((w) => [w.start, w.end] as [number, number]) }));
      for (const c of clips.filter((x) => x.on)) await narralumeApi.touchUp({ id: tool.id, ...where, shot_id: '', cuts: outside(c.start, c.end, end), title: c.title });
    },
    onSuccess: () => {
      if (touching!.projectId) void watchRun(touching!.projectId);
      onStarted();
    },
    ...failed,
  });
  const funclip = useMutation({
    mutationFn: () => {
      const keptText = every.filter((w) => !gone.includes(w.id)).map((w) => w.text).join('').trim();
      const targetText = funText.trim() || keptText;
      return narralumeApi.runFunClip({
        asset_id: asset.id,
        project_id: touching!.projectId || null,
        mode: funMode,
        target_text: funMode === 'text' ? targetText : null,
        speaker_id: funMode === 'speaker' ? funSpeaker.trim() : null,
        use_funasr: useFunasr,
      });
    },
    onSuccess: (res) => {
      if (touching!.projectId) void watchRun(touching!.projectId);
      setToast(`已提交 FunClip 精剪任务（识别引擎：${res.asr_engine}）`);
      onStarted();
    },
    ...failed,
  });
  const editorProjectId = touching!.projectId || projects[0]?.id || '';
  const removed = out.reduce((n, w) => n + w.end - w.start, 0);
  /** 全都剪掉了就留回来，不然全剪掉。 */
  const toggle = (ids: string[]) => setGone((now) => (ids.every((x) => now.includes(x)) ? now.filter((x) => !ids.includes(x)) : [...new Set([...now, ...ids])]));

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <button type="button" onClick={onBack} className="flex items-center gap-1.5 self-start text-[13px] text-[var(--muted)] hover:text-[var(--text)]">
        <ArrowLeft className="h-4 w-4" />
        别的处理
      </button>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[18px] font-semibold">{tool.name}</h3>
          {editorProjectId && (
            <button
              type="button"
              data-testid="open-openreel-transcript"
              onClick={() => { setTouching(null); navigate(`/projects/${editorProjectId}/manual?cut=transcript`); }}
              className={PILL}
            >
              <ExternalLink className="h-3.5 w-3.5 text-[var(--accent)]" />
              直达剪辑台原生转写精剪
            </button>
          )}
        </div>
        <p className="mt-1 text-[13.5px] text-[var(--muted)]">
          {tool.what}
          {lines.length > 0 && !again && (
            <button type="button" onClick={() => setAgain(true)} className="ml-3 text-[var(--accent)] underline underline-offset-2">
              听错了，重听一遍
            </button>
          )}
        </p>
      </div>
      <div data-testid="funclip-box" className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3 text-[12.5px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-medium text-[var(--text)]">
            <UserCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
            FunClip 台词与说话人精剪
          </span>
          <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--muted)]">
            <StudioSwitch testId="funclip-funasr-switch" ariaLabel="启用中文语音识别" checked={useFunasr} onCheckedChange={setUseFunasr} />
            <span>启用中文语音识别（FunASR）</span>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={funMode === 'text'} onClick={() => setFunMode('text')} className={PILL}>按选定台词</button>
          <button type="button" aria-pressed={funMode === 'speaker'} onClick={() => setFunMode('speaker')} className={PILL}>按说话人</button>
          {funMode === 'text' ? (
            <input data-testid="funclip-target-text" value={funText} onChange={(e) => setFunText(e.target.value)} aria-label="保留的台词内容" placeholder="留空自动采用当前保留台词，或粘贴指定句段" className="min-w-[180px] flex-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
          ) : (
            <input data-testid="funclip-speaker-id" value={funSpeaker} onChange={(e) => setFunSpeaker(e.target.value)} aria-label="说话人编号" placeholder="例如 spk0、spk1" className="w-36 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)]" />
          )}
          <button type="button" data-testid="funclip-run-btn" disabled={funclip.isPending || (funMode === 'speaker' && !funSpeaker.trim()) || (funMode === 'text' && !funText.trim() && !every.some((w) => !gone.includes(w.id)))} onClick={() => funclip.mutate()} className={PRIMARY}>
            {funclip.isPending ? <Spin /> : <Scissors className="h-3.5 w-3.5" />}
            一键精剪
          </button>
        </div>
      </div>
      {!data ? (
        <Spin />
      ) : data.job && !JOB_ENDED.includes(data.job.state) ? (
        <p className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]">
          <Ring value={data.job.progress ? Math.round(data.job.progress * 100) : null} label="听台词" />
          {data.job.state === 'WAITING_DEVICE' ? '等能识别声音的电脑上线' : '正在听台词，听完就能剪'}
        </p>
      ) : !lines.length || again ? (
        <div className="space-y-3">
          <p className="text-[13.5px] text-[var(--muted)]">{data.job ? '这段里没有听到说话。换一段有台词的，或者换种语言再听。' : '先把里面说的话听出来，大约要和片子一样长的时间。'}</p>
          <div className="flex items-center gap-3">
            <Choice label="说的是" value={data.languages[spoken]}>
              {(close) => data.languages.map((n, i) => <Option key={n} on={i === spoken} onClick={() => (setSpoken(i), close())}>{n}</Option>)}
            </Choice>
          <button type="button" data-testid="listen" disabled={listen.isPending} onClick={() => listen.mutate()} className={PRIMARY}>
            {listen.isPending ? <Spin /> : <Sparkles className="h-4 w-4" />}
            {data.job || again ? '再听一遍' : '听台词'}
          </button>
          </div>
        </div>
      ) : tool.words === 'translate' ? (
        <WordsDub tool={tool} lines={lines} where={where} onStarted={onStarted} onSeek={onSeek} />
      ) : tool.words === 'drop' ? (
        <>
          <ul data-testid="word-lines" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
            {lines.map((s: WordLine, i) => (
              <li key={i} className="group flex items-start gap-3 rounded-lg px-2 py-1.5 hover:bg-[var(--surface-raised)]">
                <button type="button" aria-label={`从 ${formatSeconds(s.start)} 播放`} onClick={() => onSeek(s.start, s.end)} className="timecode mt-0.5 flex w-[58px] shrink-0 items-center gap-1 text-[12px] text-[var(--muted)] hover:text-[var(--text)]">
                  <Play className="h-3 w-3" />
                  {formatSeconds(s.start)}
                </button>
                <p className="flex-1 text-[14.5px] leading-relaxed">
                  {parts[i].map((w) => (
                    <button key={w.id} type="button" aria-pressed={gone.includes(w.id)} onClick={() => toggle([w.id])} className="rounded-[3px] hover:bg-[var(--accent-soft)] aria-pressed:text-[var(--muted-dim)] aria-pressed:line-through">
                      {/^[\x20-\x7e]+$/.test(w.text) ? `${w.text}\u00a0` : w.text}
                    </button>
                  ))}
                </p>
                <button type="button" aria-label={`整句剪掉或留下：${s.text}`} title="整句剪掉或留下" onClick={() => toggle(parts[i].map((w) => w.id))} className="mt-0.5 rounded-full p-1 text-[var(--muted)] opacity-0 hover:text-[var(--text)] focus-visible:opacity-100 group-hover:opacity-100">
                  <Scissors className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-3">
            <p className="mr-auto text-[13px] text-[var(--muted)]">{gone.length ? `会短 ${removed.toFixed(1)} 秒` : '点哪个字就剪掉哪个，再点一下留回来；整句用右边的剪刀。'}</p>
            {gone.length > 0 && (
              <button type="button" onClick={() => setGone([])} className={PILL}>
                <RotateCcw className="h-3.5 w-3.5" />
                全留回来
              </button>
            )}
            <button type="button" data-testid="cut-words" disabled={!gone.length || gone.length === every.length || cut.isPending} onClick={() => cut.mutate()} className={PRIMARY}>
              {cut.isPending ? <Spin /> : <Scissors className="h-4 w-4" />}
              剪出来
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Choice label="切" value={`${count || data.ask.count[0]} 条`}>
              {(close) => data.ask.count.map((n) => <Option key={n} on={n === (count || data.ask.count[0])} onClick={() => (setCount(n), close())}>{n} 条</Option>)}
            </Choice>
            <Choice label="每条" value={`大约 ${seconds || data.ask.seconds[1]} 秒`}>
              {(close) => data.ask.seconds.map((n) => <Option key={n} on={n === (seconds || data.ask.seconds[1])} onClick={() => (setSeconds(n), close())}>{n} 秒</Option>)}
            </Choice>
            <input value={want} onChange={(e) => setWant(e.target.value)} aria-label="有什么要求" placeholder="有什么要求？比如：只要吵架的部分" className="min-w-[200px] flex-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
            <button type="button" data-testid="pick-clips" disabled={pick.isPending} onClick={() => pick.mutate()} className={clips.length ? PILL : PRIMARY}>
              {pick.isPending ? <Spin /> : <Sparkles className="h-4 w-4" />}
              {pick.isPending ? '正在挑' : clips.length ? '重新挑' : '让 AI 挑'}
            </button>
          </div>
          <ul data-testid="picked-clips" className="min-h-0 flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto">
            {clips.map((c, i) => (
              <li key={`${c.first}-${c.last}`} className="flex items-start gap-3 py-3">
                <input type="checkbox" checked={c.on} aria-label={`要“${c.title}”`} onChange={() => setClips(clips.map((x, n) => (n === i ? { ...x, on: !x.on } : x)))} className="mt-1 h-4 w-4 accent-[var(--accent)]" />
                <div className="min-w-0 flex-1">
                  <input value={c.title} aria-label="标题" onChange={(e) => setClips(clips.map((x, n) => (n === i ? { ...x, title: e.target.value } : x)))} className="w-full bg-transparent text-[14px] font-medium text-[var(--text)]" />
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--muted)]">{c.why}</p>
                </div>
                <button type="button" onClick={() => onSeek(c.start, c.end)} className={`${PILL} shrink-0`}>
                  <Play className="h-3 w-3" />
                  {formatSeconds(c.start)} 起，{Math.round(c.end - c.start)} 秒
                </button>
              </li>
            ))}
          </ul>
          {clips.length > 0 && (
            <button type="button" data-testid="cut-clips" disabled={!clips.some((c) => c.on) || cut.isPending} onClick={() => cut.mutate()} className={`${PRIMARY} self-end`}>
              {cut.isPending ? <Spin /> : <Scissors className="h-4 w-4" />}
              切这 {clips.filter((c) => c.on).length} 条
            </button>
          )}
        </>
      )}
    </div>
  );
};
