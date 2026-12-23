import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquareShare, MessagesSquare, Square } from 'lucide-react';

import { AskElsewhere } from '@/components/HandoffDialog';
import { StageKit } from '@/components/StageKit';
import { narralumeApi } from '@/lib/api';
import type { TrendCandidate, ViralOptions } from '@/lib/types';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import { WatchDaily } from './Ranking';
import { compact, PILL, PRIMARY, Spin } from './ui';

/** 近三十天大家在聊什么：AI 定怎么搜，检索工具去各平台找原帖，同一件事放在一起。 */
export const Discussions: React.FC<{ source: ViralOptions['sources'][number]; options: ViralOptions; onIdea: (idea: string) => void }> = ({ source, options, onIdea }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const [text, setText] = useState('');
  const [topic, setTopic] = useState('');
  const [asking, setAsking] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [task, setTask] = useState('');
  const job = useQuery({
    queryKey: ['job', task],
    queryFn: () => narralumeApi.getJob(task),
    enabled: Boolean(task),
    refetchInterval: (q) => (q.state.data && JOB_ENDED.includes(q.state.data.state) ? false : 1500),
  }).data;
  const { data } = useQuery({ queryKey: ['trends', source.id, topic], queryFn: () => narralumeApi.listTrends({ scope: source.id, cohort: topic, limit: String(options.show_most) }) });
  useEffect(() => {
    if (job?.state === 'succeeded') void cache.invalidateQueries({ queryKey: ['trends'] });
  }, [job?.state, cache]);

  const start = async (how: { handoff?: boolean; answer?: string } = {}) => {
    const keyword = text.trim();
    const res = await narralumeApi.collectTrends({ source: source.id, keyword, ...how });
    if (res.prompt) return setPrompt(res.prompt);
    setPrompt('');
    setTask(res.job_id);
    setTopic(keyword);
  };
  const go = async (how: { handoff?: boolean } = {}) => {
    setAsking(true);
    try {
      await start(how);
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setAsking(false);
    }
  };
  const stories = useMemo(() => {
    const by = new Map<string, TrendCandidate[]>();
    for (const c of data?.items ?? []) {
      const story = c.provenance.story || c.title;
      by.set(story, [...(by.get(story) ?? []), c]);
    }
    return [...by];
  }, [data]);
  const looking = Boolean(job && !JOB_ENDED.includes(job.state));
  const places = Object.entries(data?.places ?? {});
  return (
    <section aria-label={source.name} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-[var(--text)]">{source.name}</h2>
        <StageKit stage="trend_plan" name="怎么搜" className={PILL} />
      </div>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void go();
        }}
      >
        <input data-testid="talk-input" value={text} onChange={(e) => setText(e.target.value)} aria-label="想知道大家怎么聊的题材" placeholder="写个题材，比如“职场短剧”" className="h-10 min-w-[220px] flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)] focus:outline-none" />
        <button type="submit" data-testid="talk-go" disabled={asking || looking || !text.trim()} className={PRIMARY}>
          {asking ? <Spin /> : <MessagesSquare className="h-4 w-4" />}
          {asking ? 'AI 在想怎么搜' : '看看大家怎么聊'}
        </button>
        {asking ? (
          <button type="button" onClick={() => void narralumeApi.stopWriting('trends')} className={PILL}>
            <Square className="h-3.5 w-3.5" />
            停下
          </button>
        ) : (
          <button type="button" disabled={looking || !text.trim()} onClick={() => void go({ handoff: true })} className={PILL}>
            <MessageSquareShare className="h-3.5 w-3.5" />
            我自己找 AI 想
          </button>
        )}
      </form>
      <p className="text-[12.5px] text-[var(--muted)]">{source.hint}</p>
      {prompt && <AskElsewhere prompt={prompt} onAnswer={(answer) => start({ answer })} />}
      {data && data.topics.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {data.topics.map((t) => (
            <button key={t.name} type="button" aria-pressed={topic === t.name} onClick={() => setTopic(topic === t.name ? '' : t.name)} className={PILL}>
              {t.name} <span className="text-[var(--muted)]">{t.count}</span>
            </button>
          ))}
          {topic && <WatchDaily source={source.id} keyword={topic} />}
        </div>
      )}
      {job && looking && (
        <div role="status" className="flex items-center gap-3 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] px-4 py-3 text-[13.5px] text-[var(--text)]">
          <Spin /> {job.wait_reason || `正在各平台找“${topic}”`}
          <button type="button" onClick={() => void narralumeApi.cancelJob(job.id).catch((err: Error) => setToast(err.message))} className={`${PILL} ml-auto`}>
            停下
          </button>
        </div>
      )}
      {job?.state === 'failed' && (
        <p role="alert" className="rounded-xl border border-[var(--border)] px-4 py-3 text-[13px] text-[var(--text)]">
          这次没有找成：{job.wait_reason}
        </p>
      )}
      {places.length > 0 && (
        <ul aria-label="每个平台取到多少" className="flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-[var(--muted)]">
          {places.map(([name, p]) => (
            <li key={name}>
              {name}：{[p.count > 0 && `${p.count} 条`, p.state !== 'ok' && (options.place_states[p.state] ?? p.state)].filter(Boolean).join('，')}
            </li>
          ))}
        </ul>
      )}
      <ul data-testid="talk-list" className="grid grid-cols-1 gap-x-10 lg:grid-cols-2">
        {stories.map(([story, posts]) => (
          <li key={story} className="min-w-0 space-y-1.5 border-b border-[var(--border-subtle)] py-3.5">
            <div className="flex items-start gap-3">
              <h3 className="min-w-0 flex-1 text-[14px] leading-snug text-[var(--text)]">{story}</h3>
              <button type="button" onClick={() => onIdea(story)} className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[12px] text-[var(--text)]">
                拿来做片
              </button>
            </div>
            {posts.map((c) => (
              <p key={c.id} className="flex flex-wrap items-baseline gap-x-3 text-[12.5px] text-[var(--muted)]">
                <a href={c.provenance.source_receipt} target="_blank" rel="noreferrer" title={c.title} className="text-[var(--text)] underline decoration-[var(--border)] underline-offset-2 hover:text-[var(--accent)]">
                  {c.platform} 原帖
                </a>
                {Object.entries(c.metrics)
                  .filter(([k, v]) => v != null && options.metric_names[k])
                  .map(([k, v]) => (
                    <span key={k}>
                      {compact(v!)} {options.metric_names[k]}
                    </span>
                  ))}
                <span>{c.published_at ? new Date(c.published_at).toLocaleDateString('zh-CN', { timeZone: 'UTC' }) : '没写发布时间'}</span>
              </p>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
};
