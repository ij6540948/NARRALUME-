import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Flame, Gauge, MessageSquareShare, ScanText, ShieldCheck, Square, Users, Zap } from 'lucide-react';
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from 'recharts';

import { AskElsewhere } from '@/components/HandoffDialog';
import { NowWriting } from '@/components/LiveStage';
import { StageKit } from '@/components/StageKit';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import { formatClock } from '@/lib/time';
import type { ReferenceVideo, ScriptStudy, ViralBoneSkinItem } from '@/lib/types';
import { useWriting } from '@/lib/useActivity';
import { useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY, Spin } from './ui';

const cleanText = (v: unknown): string => (typeof v === 'string' ? sanitizeVisibleText(v.trim()) : '');
const fmtBoneSkin = (item: ViralBoneSkinItem): string =>
  typeof item === 'string' ? cleanText(item) : [cleanText(item.name || item.what), cleanText(item.detail || item.how || item.rule || item.reason)].filter(Boolean).join('：');

/** 爆款基因拆解卡：前 3 秒钩子、实测节奏标尺、上头核心引擎与「留骨丢皮」双列对照。 */
const ViralDnaCard: React.FC<{ study: ScriptStudy }> = ({ study }) => {
  const dna = study.viral_dna ?? study;
  const hook = study.hook_3s ?? dna.hook_3s;
  const engine = study.narrative_engine ?? dna.narrative_engine;
  const topo = study.character_topology ?? dna.character_topology;
  const rhythm = study.rhythm_metrics ?? dna.rhythm_metrics;
  const bs = study.bone_vs_skin ?? dna.bone_vs_skin;
  if (!hook && !engine && !topo && !rhythm && !bs) return null;

  const hookText = typeof hook === 'string'
    ? cleanText(hook)
    : hook
      ? [
          cleanText(hook.type) && `类型：${cleanText(hook.type)}`,
          cleanText(hook.trigger) && `诱因：${cleanText(hook.trigger)}`,
          cleanText(hook.visual_action || hook.visual) && `画面：${cleanText(hook.visual_action || hook.visual)}`,
          cleanText(hook.curiosity_gap || hook.summary || hook.why_it_stops_scroll) && `悬念：${cleanText(hook.curiosity_gap || hook.summary || hook.why_it_stops_scroll)}`,
          cleanText(hook.audio) && `声音：${cleanText(hook.audio)}`,
          cleanText(hook.line) && `台词：${cleanText(hook.line)}`,
        ].filter(Boolean).join('；')
      : '';

  const metrics: Array<[string, string]> = [];
  if (rhythm) {
    const avgShot = rhythm.avg_shot_seconds ?? rhythm.avg_cut_seconds;
    if (typeof avgShot === 'number' && Number.isFinite(avgShot)) metrics.push(['均镜时长', `${avgShot.toFixed(1)} 秒`]);
    if (typeof rhythm.hook_seconds === 'number' && Number.isFinite(rhythm.hook_seconds)) metrics.push(['开场钩子', `${rhythm.hook_seconds} 秒`]);
    if (typeof rhythm.first_turn_at === 'number' && Number.isFinite(rhythm.first_turn_at)) metrics.push(['首反转位', where(rhythm.first_turn_at, study.unit)]);
    if (typeof rhythm.climax_at === 'number' && Number.isFinite(rhythm.climax_at)) metrics.push(['高潮落位', where(rhythm.climax_at, study.unit)]);
    if (typeof rhythm.closeup_ratio === 'number' && Number.isFinite(rhythm.closeup_ratio)) metrics.push(['特写占比', `${Math.round(rhythm.closeup_ratio <= 1 ? rhythm.closeup_ratio * 100 : rhythm.closeup_ratio)}%`]);
    if (rhythm.dialogue_density != null && String(rhythm.dialogue_density).trim()) {
      metrics.push(['对白密度', typeof rhythm.dialogue_density === 'number' ? `${rhythm.dialogue_density.toFixed(1)} 句/分` : cleanText(String(rhythm.dialogue_density))]);
    }
    if (cleanText(rhythm.beat_density)) metrics.push(['节拍密度', cleanText(rhythm.beat_density)]);
    if (cleanText(rhythm.pacing_pattern || rhythm.pacing_label)) metrics.push(['节奏走势', cleanText(rhythm.pacing_pattern || rhythm.pacing_label)]);
  }

  const engineRows: Array<[string, string]> = typeof engine === 'string'
    ? [['核心驱动', cleanText(engine)]]
    : engine
      ? (
          [
            ['核心前提', cleanText(engine.core_premise || engine.core_goal || engine.desire)],
            ['冲突循环', cleanText(engine.conflict_loop || engine.pain_point || engine.resonance)],
            ['升级轴线', cleanText(engine.escalation_axis || engine.conflict_core || engine.stakes)],
            ['爽点兑现', cleanText(engine.payoff_mechanism || engine.payoff || engine.compensation || engine.summary)],
          ] as Array<[string, string]>
        ).filter(([, v]) => Boolean(v))
      : [];

  const topoText = typeof topo === 'string'
    ? cleanText(topo)
    : Array.isArray(topo)
      ? topo.map((n) => [cleanText(n.role_slot || n.name || n.who), cleanText(n.desire) && `想争：${cleanText(n.desire)}`, cleanText(n.leverage_over) && `拿捏：${cleanText(n.leverage_over)}`, cleanText(n.weakness) && `软肋：${cleanText(n.weakness)}`, cleanText(n.power_shift) && `反转：${cleanText(n.power_shift)}`].filter(Boolean).join('，')).filter(Boolean).join('；')
      : topo
        ? [cleanText(topo.summary), cleanText(topo.power_dynamic), cleanText(topo.protagonist) && `主角位置：${cleanText(topo.protagonist)}`, cleanText(topo.antagonist) && `对手阻力：${cleanText(topo.antagonist)}`, Array.isArray(topo.relationship_web) ? topo.relationship_web.map(cleanText).filter(Boolean).join('；') : cleanText(topo.relationship_web)].filter(Boolean).join('；')
        : '';

  const bones = (bs?.abstract_bones?.length ? bs.abstract_bones : bs?.bone?.length ? bs.bone : bs?.keep_bones ?? []).map(fmtBoneSkin).filter(Boolean);
  const skins = (bs?.proprietary_skin?.length ? bs.proprietary_skin : bs?.skin?.length ? bs.skin : bs?.drop_skins ?? []).map(fmtBoneSkin).filter(Boolean);

  return (
    <section data-testid="viral-dna-card" className="space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <h3 className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--text)]"><Flame className="h-4 w-4 text-[var(--accent)]" />爆款基因拆解卡</h3>
      {(hookText || metrics.length > 0) && (
        <div className="space-y-2 rounded-xl bg-[var(--bg)] p-3">
          {hookText && (
            <p className="text-[13px] leading-relaxed text-[var(--text)]"><span className="mr-1.5 inline-flex items-center gap-1 font-medium text-[var(--accent)]"><Zap className="h-3.5 w-3.5" />前 3 秒怎么抓人：</span>{hookText}</p>
          )}
          {metrics.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className="inline-flex items-center gap-1 text-[12px] text-[var(--muted)]"><Gauge className="h-3.5 w-3.5" />实测节奏标尺</span>
              {metrics.map(([k, v]) => (
                <span key={k} className="metric-num rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-[12px] text-[var(--text)]"><span className="text-[var(--muted)]">{k} </span>{v}</span>
              ))}
            </div>
          )}
        </div>
      )}
      {(engineRows.length > 0 || topoText) && (
        <div className="space-y-1.5 rounded-xl bg-[var(--bg)] p-3 text-[13px]">
          <p className="flex items-center gap-1.5 font-medium text-[var(--text)]"><Users className="h-3.5 w-3.5 text-[var(--accent)]" />凭什么让人上头</p>
          {engineRows.map(([k, v]) => (
            <p key={k} className="leading-relaxed text-[var(--text)]"><span className="text-[var(--muted)]">{k}：</span>{v}</p>
          ))}
          {topoText && <p className="leading-relaxed text-[var(--muted)]"><span className="text-[var(--text)]">人物关系角力：</span>{topoText}</p>}
        </div>
      )}
      {(bones.length > 0 || skins.length > 0) && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="space-y-1.5 rounded-xl bg-[var(--success-soft)] p-3">
            <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--success)]"><ShieldCheck className="h-3.5 w-3.5" />值得借的节奏「骨」</p>
            <ul className="list-disc space-y-1 pl-4 text-[12.5px] leading-relaxed text-[var(--text)]">{bones.map((b, i) => <li key={i}>{b}</li>)}</ul>
          </div>
          <div className="space-y-1.5 rounded-xl bg-[var(--error-soft)] p-3">
            <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--error)]">必须彻底丢掉的原片「皮」</p>
            <ul className="list-disc space-y-1 pl-4 text-[12.5px] leading-relaxed text-[var(--text)]">{skins.map((s, i) => <li key={i}>{s}</li>)}</ul>
          </div>
        </div>
      )}
    </section>
  );
};

const where = (n: number, unit: ScriptStudy['unit']) => (unit === 'percent' ? `${Math.round(n)}%` : formatClock(n));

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
      <ViralDnaCard study={study} />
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
