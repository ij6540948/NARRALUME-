import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Lightbulb, MessageSquareShare, Square } from 'lucide-react';

import { AskElsewhere } from '@/components/HandoffDialog';
import { NowWriting } from '@/components/LiveStage';
import { StageKit } from '@/components/StageKit';
import { narralumeApi } from '@/lib/api';
import type { TrendAdvice, ViralOptions } from '@/lib/types';
import { useWriting } from '@/lib/useActivity';
import { useStudioStore } from '@/store/useStudioStore';
import { Choice, Option, PILL, PRIMARY, Spin } from './ui';

const day = (iso: string) => new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

/** 一条数据的出处，点开看原帖。 */
const Cite: React.FC<{ advice: TrendAdvice; n: number }> = ({ advice, n }) => {
  const c = advice.cited[n];
  return (
    <a href={c.url} target="_blank" rel="noreferrer" title={`${c.title}，${day(c.seen_at)} 看到`} className="whitespace-nowrap text-[12.5px] text-[var(--accent)] underline-offset-2 hover:underline">
      {c.platform} 原帖
    </a>
  );
};

const Shown: React.FC<{ advice: TrendAdvice; few: number; onIdea: (idea: string) => void }> = ({ advice, few, onIdea }) => (
  <div data-testid="advice" className="space-y-7">
    <div className="space-y-1.5">
      <p className="text-[14px] leading-relaxed text-[var(--text)]">{advice.summary}</p>
      <p className="text-[12.5px] text-[var(--muted)]">
        看了 {advice.covers.count} 条，来自{advice.covers.platforms.join('、')}，最早 {day(advice.covers.oldest)}，最新 {day(advice.covers.newest)}。
        {advice.covers.without_views > 0 && `其中 ${advice.covers.without_views} 条没有播放量。`}
        {advice.covers.count < few && '样本太少，只能参考。'}
      </p>
    </div>
    <ol className="grid grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-2">
      {advice.ideas.map((idea) => (
        <li key={idea.title} className="min-w-0 space-y-3 border-t border-[var(--border)] pt-4">
          <div className="flex items-start justify-between gap-4">
            <h3 className="min-w-0 text-[16px] font-semibold leading-snug text-[var(--text)]">{idea.title}</h3>
            <button type="button" data-testid="advice-use" onClick={() => onIdea(`${idea.title}\n${idea.pitch}`)} className={PILL}>
              拿来做片
            </button>
          </div>
          <p className="text-[13.5px] leading-relaxed text-[var(--text)]">{idea.pitch}</p>
          <dl className="grid grid-cols-[56px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px] leading-relaxed text-[var(--text)]">
            <dt className="text-[var(--muted)]">事实</dt>
            <dd className="space-y-1">
              {idea.facts.map((f, i) => (
                <p key={i}>
                  {f.says} <Cite advice={advice} n={f.n} />
                </p>
              ))}
            </dd>
            {(
              [
                ['推断', idea.guess],
                ['没把握', idea.doubt],
                ['不撞车', idea.different],
                ['给谁看', idea.for_whom],
              ] as const
            )
              .filter(([, text]) => text)
              .map(([label, text]) => (
                <React.Fragment key={label}>
                  <dt className="text-[var(--muted)]">{label}</dt>
                  <dd>{text}</dd>
                </React.Fragment>
              ))}
          </dl>
        </li>
      ))}
    </ol>
    {advice.groups.length > 0 && (
      <div className="space-y-2">
        <h3 className="text-[14px] font-semibold text-[var(--text)]">相近的归在一起</h3>
        <ul>
          {advice.groups.map((g) => (
            <li key={g.name} className="border-b border-[var(--border-subtle)] py-2.5 text-[13px]">
              <details>
                <summary className="cursor-pointer text-[var(--text)]">
                  {g.name}，{g.members.length} 条{g.members.length < few && <span className="text-[var(--muted)]">，样本少</span>}
                </summary>
                <p className="mt-2 leading-relaxed text-[var(--muted)]">{g.why}</p>
                <ul className="mt-2 space-y-1">
                  {g.members.map((n) => (
                    <li key={n} className="flex items-baseline gap-3">
                      <span className="min-w-0 truncate text-[var(--text)]">{advice.cited[n].title}</span>
                      <Cite advice={advice} n={n} />
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      </div>
    )}
    {advice.compare && <p className="text-[13.5px] leading-relaxed text-[var(--text)]">{advice.compare}</p>}
    {advice.gaps.length > 0 && <p className="text-[13px] leading-relaxed text-[var(--muted)]">这批数据还看不出来：{advice.gaps.join('；')}</p>}
  </div>
);

/** 该拍什么：AI 看完采来的热点给选题，每条事实都连着原帖。 */
export const Advice: React.FC<{ options: ViralOptions; onIdea: (idea: string) => void }> = ({ options, onIdea }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const writing = useWriting('trends');
  const [want, setWant] = useState('');
  const [days, setDays] = useState<number | undefined>(options.periods[options.periods.length - 1]?.days);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<{ text: string; seen?: string[] } | null>(null);
  const [open, setOpen] = useState('');
  const { data } = useQuery({ queryKey: ['trend-advice'], queryFn: narralumeApi.listAdvice });
  const ask = async (how: { handoff?: boolean; answer?: string; seen?: string[] } = {}) => {
    const res = await narralumeApi.askAdvice({ date_range: days ? `${days}d` : undefined }, { want: want.trim(), ...how });
    if (res.prompt) return setPrompt({ text: res.prompt, seen: res.seen });
    setPrompt(null);
    setOpen(res.id);
    await cache.invalidateQueries({ queryKey: ['trend-advice'] });
  };
  const go = async (how: { handoff?: boolean } = {}) => {
    setBusy(true);
    try {
      await ask(how);
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const shown = data?.items.find((a) => a.id === open) ?? data?.items[0];
  return (
    <section aria-label="该拍什么" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-[var(--text)]">该拍什么</h2>
        <div className="flex flex-wrap items-center gap-2">
          {data && shown && data.items.length > 1 && (
            <Choice label="以前的建议" value={day(shown.created_at)} wide>
              {(close) =>
                data.items.map((a) => (
                  <Option key={a.id} on={a.id === shown.id} hint={a.want || undefined} onClick={() => (setOpen(a.id), close())}>
                    {day(a.created_at)}
                  </Option>
                ))
              }
            </Choice>
          )}
          <StageKit stage="suggest" name="定选题" className={PILL} />
        </div>
      </div>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <input value={want} onChange={(e) => setWant(e.target.value)} aria-label="你想做哪类片子" placeholder="想做哪类、给谁看，可以不写" className="h-10 min-w-[220px] flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)] focus:outline-none" />
        <Choice label="看多久的" value={options.periods.find((p) => p.days === days)?.name ?? '全部'}>
          {(close) =>
            [...options.periods, { days: undefined, name: '全部' }].map((p) => (
              <Option key={p.name} on={p.days === days} onClick={() => (setDays(p.days), close())}>
                {p.name}
              </Option>
            ))
          }
        </Choice>
        <button type="submit" data-testid="advice-go" disabled={busy} className={PRIMARY}>
          {busy ? <Spin /> : <Lightbulb className="h-4 w-4" />}
          给我选题
        </button>
        {busy ? (
          <button type="button" onClick={() => void narralumeApi.stopWriting('trends')} className={PILL}>
            <Square className="h-3.5 w-3.5" />
            停下
          </button>
        ) : (
          <button type="button" onClick={() => void go({ handoff: true })} className={PILL}>
            <MessageSquareShare className="h-3.5 w-3.5" />
            我自己找 AI 看
          </button>
        )}
      </form>
      {writing && <NowWriting writing={writing} className="h-[32vh]" />}
      {prompt && <AskElsewhere prompt={prompt.text} onAnswer={(answer) => ask({ answer, seen: prompt.seen })} />}
      {shown ? <Shown key={shown.id} advice={shown} few={options.few_samples} onIdea={onIdea} /> : data && <p className="text-[13.5px] text-[var(--muted)]">先更新热榜或者找几个题材，再让 AI 看着真实数据给选题。</p>}
    </section>
  );
};
