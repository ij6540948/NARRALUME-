import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquareShare, ScanText, Square } from 'lucide-react';
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from 'recharts';

import { AskElsewhere } from '@/components/HandoffDialog';
import { NowWriting } from '@/components/LiveStage';
import { StageKit } from '@/components/StageKit';
import { narralumeApi } from '@/lib/api';
import type { ReferenceVideo, ScriptStudy } from '@/lib/types';
import { useWriting } from '@/lib/useActivity';
import { useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY, Spin } from './ui';

const where = (n: number, unit: ScriptStudy['unit']) => (unit === 'percent' ? `${Math.round(n)}%` : `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`);

const Part: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="border-t border-[var(--border-subtle)] pt-4">
    <h3 className="mb-2.5 text-[14px] font-semibold text-[var(--text)]">{title}</h3>
    {children}
  </section>
);

/** 点一下就跳到片子里那个位置；文字稿没有画面可跳，只写位置。 */
const Spot: React.FC<{ n: number; unit: ScriptStudy['unit']; onSeek?: (seconds: number) => void }> = ({ n, unit, onSeek }) =>
  onSeek ? (
    <button type="button" title="跳到这里看" onClick={() => onSeek(n)} className="timecode shrink-0 text-left text-[12.5px] text-[var(--accent)] hover:underline">
      {where(n, unit)}
    </button>
  ) : (
    <span className="timecode shrink-0 text-[12.5px] text-[var(--muted)]">{where(n, unit)}</span>
  );

/** 情绪曲线和每一段的作用，横向和上面的镜头条对齐。 */
const Curve: React.FC<{ study: ScriptStudy; at?: number; onSeek?: (seconds: number) => void }> = ({ study, at, onSeek }) => {
  const end = Math.max(...study.beats.map((b) => b.to));
  const points = [{ x: 0, feeling: study.beats[0].feeling }, ...study.beats.map((b) => ({ x: (b.from + b.to) / 2, feeling: b.feeling })), { x: end, feeling: study.beats[study.beats.length - 1].feeling }];
  return (
    <figure data-testid="feeling-curve" className="space-y-1.5">
      <figcaption className="text-[12.5px] text-[var(--muted)]">观众的情绪，越高越紧张、越想看下去</figcaption>
      <div className="h-[112px]">
        <ResponsiveContainer>
          <AreaChart data={points} margin={{ top: 6, right: 0, bottom: 0, left: 0 }}>
            <XAxis type="number" dataKey="x" domain={[0, end]} hide />
            <YAxis type="number" domain={[0, 10]} hide />
            <Area type="monotone" dataKey="feeling" stroke="var(--accent)" strokeWidth={2} fill="var(--accent-soft)" isAnimationActive={false} />
            {at !== undefined && <ReferenceLine x={Math.min(at, end)} stroke="var(--text)" />}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="flex gap-[3px]">
        {study.beats.map((b, i) => (
          <button key={i} type="button" disabled={!onSeek} title={`${b.role}：${b.what}`} onClick={() => onSeek?.(b.from)} style={{ flexGrow: Math.max(b.to - b.from, end / 100) }} className={`min-w-0 basis-0 truncate rounded-md px-1.5 py-1 text-left text-[12px] ${at !== undefined && at >= b.from && at < b.to ? 'bg-[var(--accent-soft)] text-[var(--text)]' : 'bg-[var(--surface-raised)] text-[var(--muted)]'}`}>
            {b.role}
          </button>
        ))}
      </div>
    </figure>
  );
};

const List: React.FC<{ items: string[] }> = ({ items }) => (
  <ul className="list-disc space-y-1.5 pl-5 text-[13.5px] leading-relaxed text-[var(--text)] marker:text-[var(--muted-dim)]">
    {items.map((x) => (
      <li key={x}>{x}</li>
    ))}
  </ul>
);

const Result: React.FC<{ study: ScriptStudy; at?: number; onSeek?: (seconds: number) => void }> = ({ study, at, onSeek }) => {
  const u = study.unit;
  return (
    <div data-testid="script-study" className="space-y-5">
      <div className="space-y-2">
        <p className="text-[16px] font-medium leading-relaxed text-[var(--text)]">{study.one_line}</p>
        <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">
          {study.genre}。{study.want}
        </p>
      </div>
      <Curve study={study} at={at} onSeek={onSeek} />
      <Part title="它为什么能火">
        <ol className="space-y-3">
          {study.reasons.map((r) => (
            <li key={r.why} className="text-[13.5px] leading-relaxed text-[var(--text)]">
              {r.why}
              <span className="mt-0.5 flex items-baseline gap-2.5 text-[13px] text-[var(--muted)]">
                <Spot n={r.from} unit={u} onSeek={onSeek} />
                <span>
                  {r.proof}。把握{r.sure}
                </span>
              </span>
            </li>
          ))}
        </ol>
      </Part>
      <Part title="每一段起什么作用">
        <ol className="space-y-3">
          {study.beats.map((b, i) => (
            <li key={i} className="grid grid-cols-[44px_64px_minmax(0,1fr)] items-baseline gap-x-2 text-[13.5px] leading-relaxed">
              <Spot n={b.from} unit={u} onSeek={onSeek} />
              <span className="font-medium text-[var(--text)]">{b.role}</span>
              <span className="text-[var(--text)]">
                {b.what}
                <span className="block text-[13px] text-[var(--muted)]">{b.why}</span>
              </span>
            </li>
          ))}
        </ol>
      </Part>
      {study.promises.length > 0 && (
        <Part title="吊着观众的事">
          <ul className="space-y-1.5 text-[13.5px] leading-relaxed text-[var(--text)]">
            {study.promises.map((p) => (
              <li key={p.what} className="flex items-baseline gap-2.5">
                <Spot n={p.at} unit={u} onSeek={onSeek} />
                <span>
                  {p.what}
                  <span className="ml-2 text-[13px] text-[var(--muted)]">{p.paid === null ? '一直没给答案' : `${where(p.paid, u)} 给了答案`}</span>
                </span>
              </li>
            ))}
          </ul>
        </Part>
      )}
      <Part title="可以拿来用的手法">
        <ul className="space-y-3.5">
          {study.keep.map((k) => (
            <li key={k.name} className="text-[13.5px] leading-relaxed text-[var(--text)]">
              <strong className="font-medium">{k.name}</strong>
              <span className="block">{k.how}</span>
              <span className="block text-[13px] text-[var(--muted)]">
                {[k.fits && `适合：${k.fits}`, k.swap && `换成自己的：${k.swap}`, k.fails && `这时候会失灵：${k.fails}`].filter(Boolean).join('。')}
              </span>
            </li>
          ))}
        </ul>
      </Part>
      {study.weak.length > 0 && (
        <Part title="它的短板，可以超过它">
          <List items={study.weak} />
        </Part>
      )}
      {study.avoid.length > 0 && (
        <Part title="只属于它，不能照搬">
          <List items={study.avoid} />
        </Part>
      )}
      {study.people.length > 0 && (
        <Part title="人物">
          <ul className="space-y-2 text-[13.5px] leading-relaxed text-[var(--text)]">
            {study.people.map((p) => (
              <li key={p.who}>
                {p.who}，{p.role}。想要{p.want}，被{p.blocked}挡住
              </li>
            ))}
          </ul>
        </Part>
      )}
      {study.lines.length > 0 && (
        <Part title="台词的写法">
          <ul className="space-y-1.5 text-[13.5px] leading-relaxed text-[var(--text)]">
            {study.lines.map((l) => (
              <li key={`${l.at}${l.way}`} className="flex items-baseline gap-2.5">
                <Spot n={l.at} unit={u} onSeek={onSeek} />
                {l.way}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {study.unsure.length > 0 && (
        <Part title="光看这条片子判断不了的">
          <List items={study.unsure} />
        </Part>
      )}
    </div>
  );
};

/** 剧本这一块：没拆过就从这里开始拆，写到哪看到哪，能停；拆过就看结果，也能重来。 */
export const Script: React.FC<{ item: ReferenceVideo; at?: number; onSeek?: (seconds: number) => void }> = ({ item, at, onSeek }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [elsewhere, setElsewhere] = useState('');
  const writing = useWriting(item.id);
  const { data } = useQuery({ queryKey: ['study', item.id, item.studied], queryFn: () => narralumeApi.getStudy(item.id) });
  const refresh = async () => {
    setElsewhere('');
    await Promise.all([cache.invalidateQueries({ queryKey: ['study', item.id] }), cache.invalidateQueries({ queryKey: ['references'] })]);
  };
  const run = async (how: { handoff?: boolean } = {}) => {
    setBusy(true);
    try {
      const res = await narralumeApi.studyScript(item.id, how);
      if (res.prompt) setElsewhere(res.prompt);
      else await refresh();
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!data) return <Spin />;
  if (busy || writing)
    return (
      <div className="space-y-3">
        {writing ? <NowWriting writing={writing} className="h-[40vh]" /> : <p className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]"><Spin /> 正在把内容交给 AI</p>}
        <button type="button" onClick={() => void narralumeApi.stopWriting(item.id)} className={PILL}>
          <Square className="h-3.5 w-3.5" />
          停下
        </button>
      </div>
    );
  return (
    <div className="space-y-5">
      {data.study ? <Result study={data.study} at={at} onSeek={onSeek} /> : <p className="text-[13.5px] leading-relaxed text-[var(--text)]">把剧本拆透：每一段起什么作用、情绪怎么推上去、它凭什么能火、哪些手法能拿来用、哪些不能照搬。写新版本时会用上。</p>}
      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" data-testid="study-script" onClick={() => void run()} className={data.study ? PILL : PRIMARY}>
          <ScanText className="h-4 w-4" />
          {data.study ? '重新拆一遍' : '深拆剧本'}
        </button>
        <button type="button" onClick={() => void run({ handoff: true })} className={PILL}>
          <MessageSquareShare className="h-3.5 w-3.5" />
          我自己找 AI 拆
        </button>
        <StageKit stage="study" name="深拆" className={PILL} />
      </div>
      {elsewhere && <AskElsewhere prompt={elsewhere} onAnswer={async (answer) => (await narralumeApi.studyScript(item.id, { answer }), await refresh())} />}
      {data.text && (
        <details className="border-t border-[var(--border-subtle)] pt-4 text-[13.5px]" open={!data.study}>
          <summary className="cursor-pointer text-[var(--muted)]">原文</summary>
          <p className="mt-3 max-h-[46vh] overflow-y-auto whitespace-pre-wrap leading-relaxed text-[var(--text)]">{data.text}</p>
        </details>
      )}
    </div>
  );
};
