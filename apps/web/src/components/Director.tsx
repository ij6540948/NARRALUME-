import React, { useEffect, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { diffChars } from 'diff';
import { ArrowRight, Check, Eye, Loader2, MessageSquarePlus, RotateCcw, SlidersHorizontal, Trash2, Undo2, User, X } from 'lucide-react';

import { FlowingNMark } from '@/components/BrandLogo';
import { Frame } from '@/components/Frame';
import { small } from '@/components/Frame';
import { MentionBox } from '@/components/MentionBox';
import { StageKit } from '@/components/StageKit';
import { narralumeApi } from '@/lib/api';
import { formatShortDuration } from '@/lib/time';
import type { AgentPlanPreviewResponse, DirectorMessage, LiveWriting, Mentioned, PlanItem, ProjectRecord, ShotItem } from '@/lib/types';
import { Choice, Option, PILL } from '@/pages/media/ui';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const SMALL = 'flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-45';
const FIELD_NAMES = { title: '名字', description: '内容', prompt: '出片用的描述', references: '参考', seconds: '时长' } as const;

const titleOf = (i: PlanItem): string => {
  const shot = `第 ${i.number} 个镜头“${i.shot_title}”`;
  const place = i.after_number ? `第 ${i.after_number} 个镜头后面` : '最前面';
  switch (i.do) {
    case 'add':
      return `在${place}加一个镜头“${i.title}”`;
    case 'change':
      return `改${shot}`;
    case 'move':
      return `把${shot}挪到${place}`;
    case 'delete':
      return `删掉${shot}`;
    case 'lock':
      return `锁定${shot}`;
    case 'unlock':
      return `解锁${shot}`;
    case 'make':
      return `给${shot}出片`;
    case 'rename':
      return `素材“${i.was?.title}”改名叫“${i.title}”`;
  }
};

const words = (v: unknown): string => (Array.isArray(v) ? v.join('、') : typeof v === 'number' ? `${v} 秒` : String(v ?? ''));

/** 原来的和改后的并在一起：划掉的是去掉的，亮的是新加的。 */
const Changed: React.FC<{ item: PlanItem }> = ({ item }) => (
  <dl className="space-y-1.5 text-[12.5px] leading-relaxed">
    {(Object.keys(FIELD_NAMES) as Array<keyof typeof FIELD_NAMES>)
      .filter((f) => item[f] !== undefined && words(item[f]) !== words(item.was?.[f]))
      .map((f) => (
        <div key={f}>
          <dt className="text-[var(--muted)]">{FIELD_NAMES[f]}</dt>
          <dd className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[var(--text)]">
            {(f === 'description' || f === 'prompt' ? diffChars(words(item.was?.[f]), words(item[f])) : [{ value: words(item.was?.[f]), removed: true, added: false }, { value: ` ${words(item[f])}`, removed: false, added: true }]).map((p, n) => (p.added ? <ins key={n} className="rounded bg-[#65A983]/25 no-underline">{p.value}</ins> : p.removed ? <del key={n} className="text-[var(--error)] opacity-75">{p.value}</del> : <span key={n}>{p.value}</span>))}
          </dd>
        </div>
      ))}
  </dl>
);

type Decide = (planId: string, items: PlanItem[], action: 'apply' | 'reject' | 'undo' | 'reopen') => Promise<void>;

const Change: React.FC<{ planId: string; item: PlanItem; busy: boolean; decide: Decide }> = ({ planId, item, busy, decide }) => {
  const [open, setOpen] = useState(false);
  const detail = item.do === 'change' || item.do === 'add';
  return (
    <li data-testid="plan-item" data-state={item.state} className={`space-y-2 rounded-xl border p-3 ${item.state === 'applied' ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)]/50'} ${item.state === 'rejected' ? 'opacity-55' : ''}`}>
      <p className="text-[13px] font-medium text-[var(--text)]">{titleOf(item)}</p>
      {item.why && <p className="text-[12.5px] text-[var(--muted)]">{item.why}</p>}
      {open && <Changed item={item} />}
      {item.error && <p className="text-[12.5px] text-[var(--warning)]">没有做成：{item.error}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        {item.state === 'pending' && (
          <>
            <button type="button" disabled={busy} onClick={() => void decide(planId, [item], 'apply')} className={SMALL}>
              <Check className="h-3 w-3" />
              采用
            </button>
            <button type="button" disabled={busy} onClick={() => void decide(planId, [item], 'reject')} className={SMALL}>
              <X className="h-3 w-3" />
              不要
            </button>
          </>
        )}
        {item.state === 'applied' && (
          <button type="button" disabled={busy} onClick={() => void decide(planId, [item], 'undo')} className={SMALL}>
            <Undo2 className="h-3 w-3" />
            撤销这一条
          </button>
        )}
        {item.state === 'rejected' && (
          <button type="button" disabled={busy} onClick={() => void decide(planId, [item], 'reopen')} className={SMALL}>
            再考虑一下
          </button>
        )}
        {detail && (
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="ml-auto text-[12px] text-[var(--accent)]">
            {open ? '收起' : '看差别'}
          </button>
        )}
      </div>
    </li>
  );
};

const Proposal: React.FC<{ project: ProjectRecord; planId: string; item: PlanItem; index: number; fps: number; active: boolean; onPick: () => void; onUndo: () => void }> = ({ project, planId, item, index, fps, active, onPick, onUndo }) => {
  const { jobs, sketchProposal } = useStudioStore();
  const key = `${planId}:${item.option_id}`;
  const job = jobs[project.id]?.find((j) => j.params.proposal === key);
  const drawing = Boolean(job && !JOB_ENDED.includes(job.state));
  const sketch = job?.outputs?.[0];
  const used = item.state === 'applied';
  return (
    <div data-testid="proposal" data-state={item.state} className={`rounded-xl border p-2.5 ${active || used ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-subtle)] bg-[var(--bg)]/50'}`}>
      <button type="button" aria-pressed={active} onClick={onPick} className="flex w-full items-start gap-3 text-left">
        <Frame src={sketch ? `/api/v1/assets/${sketch}/content` : null} alt={item.title!} empty={drawing ? (job?.state === 'WAITING_DEVICE' ? '等显卡机' : '正在画') : '没画草图'} className="aspect-video w-28 shrink-0 rounded-lg object-cover" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[13.5px] font-semibold text-[var(--text)]">
              方案{'一二三'[index]}&ensp;{item.title}
            </span>
            <span className="timecode shrink-0 text-[11.5px] text-[var(--muted)]">{formatShortDuration(item.duration_frames ?? 0, fps)}</span>
          </span>
          <span className="mt-1 block text-[12px] leading-relaxed text-[var(--muted)]">{item.description}</span>
        </span>
      </button>
      {used ? (
        <button type="button" onClick={onUndo} className={`${SMALL} mt-2`}>
          <Undo2 className="h-3 w-3" />
          已采用，撤销
        </button>
      ) : (
        active && !sketch && !drawing && (
          <button type="button" onClick={() => void sketchProposal(project.id, key, item.description ?? '')} className="mt-2 text-[12px] text-[var(--accent)] underline underline-offset-2">
            先画张草图看看
          </button>
        )
      )}
    </div>
  );
};

/** 按结构化 mentions 列表确定性扫描高亮（无正则反查），附带真实节点 ID 与类别属性。 */
const Said: React.FC<{ message: DirectorMessage }> = ({ message }) => {
  const list = [...(message.mentions ?? [])].filter((m) => m.name).sort((a, b) => b.name.length - a.name.length);
  if (!list.length) return message.text;
  const out: React.ReactNode[] = [];
  let cursor = 0;
  let key = 0;
  while (cursor < message.text.length) {
    let bestIdx = -1;
    let bestMention: (typeof list)[number] | null = null;
    for (const m of list) {
      const idx = message.text.indexOf(`@${m.name}`, cursor);
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx;
        bestMention = m;
      }
    }
    if (bestIdx === -1 || !bestMention) {
      out.push(message.text.slice(cursor));
      break;
    }
    if (bestIdx > cursor) out.push(message.text.slice(cursor, bestIdx));
    const token = `@${bestMention.name}`;
    out.push(
      <span key={key++} className="mention" data-mention-id={bestMention.id} data-mention-kind={bestMention.kind}>
        {bestMention.asset && <img src={small(bestMention.asset)!} alt="" className="mr-1 inline h-5 w-7 rounded object-cover align-text-bottom" />}
        {token}
      </span>,
    );
    cursor = bestIdx + token.length;
  }
  return <>{out}</>;
};

/** 想得多深、改动要不要先给我看、这部片子一直要守的规矩。 */
const Habits: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const save = useStudioStore((s) => s.updateProjectSettings);
  const { depth = 'normal', assist_auto: auto = false, always = '' } = project.settings as { depth?: string; assist_auto?: boolean; always?: string };
  const pair = (label: string, options: Array<[string, boolean, Record<string, unknown>]>) => (
    <div role="radiogroup" aria-label={label} className="flex gap-1 rounded-xl bg-[var(--bg)] p-1">
      {options.map(([name, on, change]) => (
        <button key={name} type="button" role="radio" aria-checked={on} onClick={() => void save(project.id, change)} className="flex-1 rounded-lg py-1.5 text-[12.5px] text-[var(--muted)] aria-checked:bg-[var(--accent-soft)] aria-checked:text-[var(--text)]">
          {name}
        </button>
      ))}
    </div>
  );
  return (
    <Popover.Root>
      <Popover.Trigger data-testid="director-habits" aria-label="跟导演的约定" title="跟导演的约定" className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
        <SlidersHorizontal className="h-4 w-4" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} className="z-[70] w-[320px] space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-4 text-[13px] text-[var(--text)] shadow-2xl">
          <div className="space-y-1.5">
            <p>想得多深</p>
            {pair('想得多深', [['平常', depth !== 'deep', { depth: 'normal' }], ['多想一会儿', depth === 'deep', { depth: 'deep' }]])}
            <p className="text-[12px] text-[var(--muted)]">多想一会儿更周全，也更慢、更费订阅额度。写剧本和分镜也按这个来。</p>
          </div>
          <div className="space-y-1.5">
            <p>要动手改的时候</p>
            {pair('要动手改的时候', [['先给我看', !auto, { assist_auto: false }], ['直接改', auto, { assist_auto: true }]])}
          </div>
          <label className="block space-y-1.5">
            <span>这部片子一直要守的规矩</span>
            <textarea data-testid="always" rows={4} defaultValue={always} onBlur={(e) => e.target.value !== always && void save(project.id, { always: e.target.value.trim() })} placeholder="比如：不出现血腥画面；对白用北方话；主角始终戴着那条红围巾" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 leading-relaxed placeholder:text-[var(--muted-dim)]" />
          </label>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** 跟 AI 导演对话：点名镜头和素材，给方案、给改动，逐条决定。 */
export const Director: React.FC<{ project: ProjectRecord; shot?: ShotItem; fps: number; writing: LiveWriting | null }> = ({ project, shot, fps, writing }) => {
  const { asking, askDirector, selectProject, watchRun, setToast } = useStudioStore();
  const cache = useQueryClient();
  const [open, setOpen] = useState('');
  const [picked, setPicked] = useState('');
  const [deciding, setDeciding] = useState(false);
  const [previewingPlan, setPreviewingPlan] = useState<string | null>(null);
  const [planPreviews, setPlanPreviews] = useState<Record<string, AgentPlanPreviewResponse>>({});
  const [unsent, setUnsent] = useState<{ talk: string; text: string; mentions: Mentioned[] } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const talks = useQuery({ queryKey: ['talks', project.id], queryFn: () => narralumeApi.listTalks(project.id) }).data?.items ?? [];
  const { data: talk } = useQuery({ queryKey: ['talk', project.id, open], queryFn: () => (open ? narralumeApi.getTalk(open) : narralumeApi.openTalk(project.id)) });
  const cast = useQuery({ queryKey: ['cast', ''], queryFn: () => narralumeApi.listCast() }).data?.items ?? [];
  const assets = useQuery({ queryKey: ['assets', project.id], queryFn: () => narralumeApi.listAssets(project.id) }).data?.items ?? [];
  const waiting = talk && asking[talk.id];
  const messages: DirectorMessage[] = [...(talk?.messages ?? []), ...(waiting ? [{ role: 'user' as const, ...waiting }] : [])];
  const latest = [...messages].reverse().find((m) => m.proposals?.length);
  const choice = latest?.proposals?.find((p) => p.option_id === picked) ?? latest?.proposals?.find((p) => p.state !== 'applied');
  const lastAsk = [...messages].reverse().find((m) => m.role === 'user')?.text;
  const options: Mentioned[] = [
    ...(project.shots ?? []).map((s, i) => ({ kind: 'shot' as const, id: s.id, name: `${i + 1} ${s.title}`, picture: small(s.preview_url?.split('/').at(-2)) })),
    ...Object.entries(project.script_data?.sheets ?? {}).map(([name, s]) => ({ kind: 'sheet' as const, id: name, name, picture: small(s.asset_id) })),
    ...cast.map((c) => ({ kind: 'cast' as const, id: c.id, name: c.name, picture: small(c.cover) })),
    ...assets.filter((a) => /^(image|video|audio)\//.test(a.mime)).map((a) => ({ kind: 'asset' as const, id: a.id, name: a.original_name, picture: a.mime.startsWith('audio/') ? null : small(a.id) })),
  ];
  useEffect(() => void end.current?.scrollIntoView({ block: 'nearest' }), [messages.length, writing?.count]);

  const reload = () => Promise.all([cache.invalidateQueries({ queryKey: ['talk', project.id] }), cache.invalidateQueries({ queryKey: ['talks', project.id] })]);
  const send = async (text: string, mentions: Mentioned[]) => {
    if (!talk) return;
    setUnsent(null);
    if (!(await askDirector(talk.id, text, mentions.map(({ kind, id, name }) => ({ kind, id, name })), shot?.id))) setUnsent({ talk: talk.id, text, mentions });
    await Promise.all([reload(), selectProject(project.id)]);
  };
  const decide: Decide = async (planId, items, action) => {
    setDeciding(true);
    try {
      for (const i of items) await (action === 'apply' ? narralumeApi.applyAgentPlan(planId, i.option_id) : narralumeApi.decidePlanItem(planId, i.option_id, action));
    } catch (err) {
      setToast((err as Error).message);
    }
    await Promise.all([reload(), selectProject(project.id), cache.invalidateQueries({ queryKey: ['assets'] })]);
    if (items.some((i) => i.do === 'make')) void watchRun(project.id);
    setDeciding(false);
  };
  const remove = async (id: string) => {
    await narralumeApi.deleteTalk(id).catch((err: Error) => setToast(err.message));
    setOpen('');
    await reload();
  };
  const begin = async () => {
    const made = await narralumeApi.openTalk(project.id, true);
    setOpen(made.id);
    await reload();
  };
  const previewPlan = async (planId: string, optionId?: string) => {
    setPreviewingPlan(planId);
    try {
      const res = await narralumeApi.previewAgentPlan(planId, {
        expected_revision: project.current_revision,
        ...(optionId ? { option_id: optionId } : {}),
      });
      setPlanPreviews((prev) => ({ ...prev, [planId]: res }));
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setPreviewingPlan(null);
    }
  };

  return (
    <>
      <div className="mb-2 flex items-center gap-1.5">
        <div className="min-w-0 flex-1 overflow-hidden">
          <Choice label="对话" value={talk?.title ?? '…'}>
            {(close) =>
              talks.map((t) => (
                <div key={t.id} className="flex items-center">
                  <Option on={t.id === talk?.id} onClick={() => (setOpen(t.id), close())}>
                    <span className="truncate">{t.title}</span>
                  </Option>
                  <button type="button" aria-label={`删掉对话“${t.title}”`} title="只删对话，采用过的改动都留着" onClick={() => void remove(t.id)} className="shrink-0 rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--error)]">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            }
          </Choice>
        </div>
        <button type="button" data-testid="new-talk" aria-label="另开一个对话" title="另开一个对话" onClick={() => void begin()} className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
          <MessageSquarePlus className="h-4 w-4" />
        </button>
        <Habits project={project} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
        {talk && messages.length === 0 && <p className="py-6 text-center text-[13px] leading-relaxed text-[var(--muted)]">告诉导演接下来想拍什么，它会按前后镜头给你两个方案。也可以让它改：打一个 @ 点名镜头、角色或素材，比如“@3 太长了，压到四秒”。</p>}
        {messages.map((m, i) => (
          <div key={i} className="space-y-2.5">
            <div className={`flex items-start gap-2.5 ${m.role === 'user' ? 'flex-row-reverse' : ''}`}>
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)]">{m.role === 'user' ? <User className="h-3.5 w-3.5" /> : <FlowingNMark size={15} />}</span>
              <p className={`min-w-0 whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-[13px] leading-relaxed text-[var(--text)] ${m.role === 'user' ? 'bg-[var(--accent-soft)]' : 'bg-[var(--surface-raised)]'}`}>
                <Said message={m} />
              </p>
            </div>
            {m.proposals?.map((p, n) => (
              <Proposal key={p.option_id} project={project} planId={m.plan_id!} item={p} index={n} fps={fps} active={m === latest && p === choice} onPick={() => m === latest && setPicked(p.option_id)} onUndo={() => void decide(m.plan_id!, [p], 'undo')} />
            ))}
            {m.plan_id && Boolean(m.proposals?.length || m.changes?.length) && (
              <div className="space-y-1.5">
                <button
                  type="button"
                  data-testid="director-preview-plan"
                  disabled={previewingPlan === m.plan_id}
                  onClick={() => void previewPlan(m.plan_id!, m === latest ? choice?.option_id : undefined)}
                  className={SMALL}
                >
                  {previewingPlan === m.plan_id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eye className="h-3 w-3" />}
                  预览执行计划
                </button>
                {planPreviews[m.plan_id] && (
                  <div data-testid="director-plan-preview-card" className="space-y-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-2.5 text-[12px] text-[var(--muted)]">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--text)]">
                      <span>预计改动 {planPreviews[m.plan_id].diff.length} 项 · 触发渲染 {planPreviews[m.plan_id].estimates.renders} 次</span>
                      <span>{planPreviews[m.plan_id].estimates.requires_human_approval ? '需你确认后执行' : '可直接执行'}</span>
                    </div>
                    {planPreviews[m.plan_id].diff.slice(0, 5).map((d, idx) => (
                      <p key={idx} className="truncate">· {titleOf(d)}</p>
                    ))}
                  </div>
                )}
              </div>
            )}
            {Boolean(m.changes?.length) && (
              <>
                {m.changes!.filter((c) => c.state === 'pending').length > 1 && (
                  <button type="button" data-testid="apply-all" disabled={deciding} onClick={() => void decide(m.plan_id!, m.changes!.filter((c) => c.state === 'pending'), 'apply')} className={PILL}>
                    <Check className="h-3.5 w-3.5" />
                    全部采用
                  </button>
                )}
                <ul className="space-y-2">
                  {m.changes!.map((c) => (
                    <Change key={c.option_id} planId={m.plan_id!} item={c} busy={deciding} decide={decide} />
                  ))}
                </ul>
              </>
            )}
          </div>
        ))}
        {waiting && (
          <div role="status" className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)]">
              <FlowingNMark size={15} />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5 rounded-xl bg-[var(--surface-raised)] px-3 py-2 text-[13px] leading-relaxed text-[var(--text)]">
              {writing?.lines.map((line, i) => <p key={i}>{line}</p>)}
              <p className="flex items-center gap-2 text-[var(--muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> {writing?.count ? '还在往下写' : '导演正在看你的片子'}
              </p>
            </div>
          </div>
        )}
        {unsent && unsent.talk === talk?.id && !waiting && (
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] p-3 text-[13px] text-[var(--text)]">
            <p>{unsent.text}</p>
            <p className="flex items-center justify-between gap-2 text-[12.5px] text-[var(--warning)]">
              这句导演没有答上来
              <button type="button" onClick={() => void send(unsent.text, unsent.mentions)} className={SMALL}>
                <RotateCcw className="h-3 w-3" />
                再问一次
              </button>
            </p>
          </div>
        )}
        <div ref={end} />
      </div>
      {latest?.plan_id && choice && choice.state !== 'applied' && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" data-testid="ai-apply-proposal-btn" disabled={Boolean(waiting) || deciding} onClick={() => void decide(latest.plan_id!, [choice], 'apply')} className="btn-iris rounded-full py-2 text-[13px] font-medium disabled:opacity-50">
            采用方案
          </button>
          <button type="button" disabled={Boolean(waiting) || !lastAsk} onClick={() => void send(`这几个都不合适，换两个不一样的。${lastAsk}`, [])} className={`${PILL} justify-center py-2`}>
            <RotateCcw className="h-3.5 w-3.5" />
            <span>再试一次</span>
          </button>
        </div>
      )}
      <MentionBox options={options} placeholder="告诉我你想怎样修改…" disabled={!talk || Boolean(waiting)} onSend={(text, mentions) => void send(text, mentions)}>
        <button type="submit" aria-label="发送" className="btn-iris ml-auto flex h-8 w-8 items-center justify-center rounded-full disabled:opacity-50">
          <ArrowRight className="h-4 w-4" />
        </button>
      </MentionBox>
      <div className="mt-2 flex">
        <StageKit stage="assist" projectId={project.id} name="导演" />
      </div>
    </>
  );
};
