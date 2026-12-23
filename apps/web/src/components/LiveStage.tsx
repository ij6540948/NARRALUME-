import React, { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellRing, Check, Eye, ImageUp, Loader2, MonitorCheck, Pencil, RotateCcw, Square } from 'lucide-react';

import { Frame } from '@/components/Frame';
import { JOB_TEXT, RunControls } from '@/components/RunPanel';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import { spell, useActivity, useNow } from '@/lib/useActivity';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { Attention, LiveItem, LiveWriting, ProjectActivity, ProjectRecord, WorkflowStep } from '@/lib/types';

const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]';
export const nameOf = (i: { number?: number | null; sheet?: string | null; job_kind?: string }) => (i.number ? `镜头 ${i.number}` : i.sheet ? `“${i.sheet}”的形象图` : (JOB_NAMES[i.job_kind ?? ''] ?? '这一件'));

/** AI 正在写什么：字是真的一句句写出来的。 */
export const NowWriting: React.FC<{ writing: LiveWriting; className?: string }> = ({ writing, className = '' }) => {
  const box = useRef<HTMLDivElement>(null);
  const now = useNow(true);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [writing.count]);
  return (
    <section data-testid="now-writing" aria-live="off" className={`flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] ${className}`}>
      <header className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3">
        <span className="flex items-center gap-2.5 text-[14px] font-medium text-[var(--text)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)] motion-reduce:animate-none" />
          正在写{writing.title}
        </span>
        <span className="timecode text-[12px] text-[var(--muted)]">
          {writing.count > 0 && `${writing.count} 字，`}已经 {spell((now - Date.parse(writing.since)) / 1000)}
        </span>
      </header>
      <div ref={box} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-5 py-4 text-[13.5px] leading-relaxed text-[var(--muted)]">
        {writing.lines.length === 0 && <p>AI 正在读你的创意和前面写好的内容，马上动笔。</p>}
        {writing.lines.map((line, i) => (
          <p key={i} className={i === writing.lines.length - 1 ? 'text-[var(--text)]' : ''}>
            {line}
            {i === writing.lines.length - 1 && <span className="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[2px] animate-pulse bg-[var(--accent)] motion-reduce:animate-none" />}
          </p>
        ))}
      </div>
    </section>
  );
};

const DELIVERY = { ok: '查过了，可以交付', seen: '你看过了，可以交付', checking: '正在检查', wrong: '还不能交付', unchecked: '还没有查完' } as const;

/** 成片能不能交付：差在哪都写出来，用户看过点头也算数。 */
export const DeliveryNote: React.FC<{ projectId: string; assetId?: string | null }> = ({ projectId, assetId }) => {
  const delivery = useActivity(projectId)?.delivery;
  const setToast = useStudioStore((s) => s.setToast);
  const watchRun = useStudioStore((s) => s.watchRun);
  if (!delivery || (assetId && assetId !== delivery.asset_id)) return null;
  const stuck = delivery.state === 'wrong' || delivery.state === 'unchecked';
  const seen = async () => {
    try {
      await narralumeApi.filmSeen(projectId);
      await watchRun(projectId);
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  return (
    <section data-testid="delivery" data-state={delivery.state} className="space-y-2 border-l-2 pl-3.5 text-[13px]" style={{ borderColor: stuck ? 'var(--warning)' : 'var(--border)' }}>
      <h2 className="font-medium text-[var(--text)]">{DELIVERY[delivery.state]}</h2>
      {delivery.state !== 'seen' && delivery.reasons.length > 0 && (
        <ul className="max-h-28 space-y-1 overflow-y-auto text-[12.5px] leading-relaxed text-[var(--muted)]">
          {delivery.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      {delivery.said && <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">AI 审片说：{delivery.said}</p>}
      {stuck && (
        <button type="button" data-testid="film-seen" onClick={() => void seen()} className={PILL}>
          <Eye className="h-3.5 w-3.5" />
          我看过了，可以交付
        </button>
      )}
    </section>
  );
};

/** 总导演在每一关说了什么、退给了谁。 */
export const ChiefNotes: React.FC<{ steps: WorkflowStep[] }> = ({ steps }) => {
  const said = steps.flatMap((s) => (s.chief_said ?? []).map((c) => ({ ...c, step: s.title })));
  if (!said.length) return null;
  return (
    <section data-testid="chief" className="space-y-2.5">
      <h2 className="text-[15px] font-semibold text-[var(--text)]">总导演怎么说</h2>
      <ol className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] text-[13.5px] leading-relaxed">
        {said.map((c) => (
          <li key={c.at} className="grid grid-cols-1 gap-x-5 gap-y-1 py-2.5 sm:grid-cols-[92px_104px_minmax(0,1fr)]">
            <span className="text-[var(--muted)]">{c.step}</span>
            <span className={c.pass ? 'text-[var(--text)]' : 'text-[var(--warning)]'}>{c.pass ? '放行' : c.pass === null ? '没看成' : c.back_to ? '退回重写' : '有意见'}</span>
            <span className="text-[var(--text)]">
              {c.say}
              {c.change && (
                <span className="block text-[13px] text-[var(--muted)]">
                  {c.back_to && `让“${c.back_to}”改：`}
                  {c.change}
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
};

/** 要你拿主意的事，一件一条，每条都给得出下一步。 */
export const NeedsYou: React.FC<{ project: ProjectRecord; items: Attention[] }> = ({ project, items }) => {
  const navigate = useNavigate();
  const { approveRunStep, updateGuidedStep, useOwnMedia: ownMedia, useOwnSheet: ownSheet, submitShotGenerate: shoot, selectTake, setToast, watchRun } = useStudioStore();
  const redo = async (jobId: string) => {
    try {
      await narralumeApi.retryJob(jobId);
      void watchRun(project.id);
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const retake = async (shotId: string) => {
    if (await shoot(project.id, shotId)) setToast('排上了，出好自动检查');
  };
  const follow = async (shotId: string) => {
    try {
      await narralumeApi.takeAdvice(project.id, shotId);
      await retake(shotId);
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const look = async (page: number) => {
    await updateGuidedStep(project.id, page);
    navigate(`/projects/${project.id}/guided`);
  };
  if (items.length === 0) return null;
  return (
    <ul data-testid="needs-you" className="space-y-2.5">
      {items.map((a) => (
        <li key={a.kind + (a.job_id ?? '')} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent)] bg-[var(--accent-soft)] px-5 py-3.5">
          <div className="flex min-w-0 flex-1 items-start gap-3 text-[13.5px] text-[var(--text)]">
            <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
            <div className="min-w-0">
              <p className="font-medium">
                {a.kind === 'approve' && `要开始“${a.title}”了，先请你看一眼`}
                {a.kind === 'item' && `${nameOf(a)}停在这里，等你决定`}
                {a.kind === 'machine' && '能做这一步的电脑还没有上线'}
                {a.kind === 'stopped' && `“${a.title}”没有完成`}
                {a.kind === 'check' && `镜头 ${a.number} 检查没过，请你看一眼`}
              </p>
              <p className="mt-0.5 line-clamp-3 break-words text-[12.5px] text-[var(--muted)]">
                {a.kind === 'approve' && '前面做好的都可以改。点继续之前不会往下做。'}
                {a.kind === 'item' && `${a.reason ? `${a.reason}。` : ''}其他的照常在做。`}
                {a.kind === 'machine' && '打开那台电脑就会自动开始，不用重新点。'}
                {(a.kind === 'stopped' || a.kind === 'check') && a.reason}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {a.kind === 'approve' && (
              <>
                <button type="button" onClick={() => void look(a.step_id === 'storyboard' ? 2 : a.step_id === 'references' ? 3 : 4)} className={PILL}>
                  <Pencil className="h-3.5 w-3.5" />
                  看看，改一改
                </button>
                <button type="button" data-testid="auto-approve" onClick={() => void approveRunStep(project.id)} className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[13px] font-medium">
                  <Check className="h-3.5 w-3.5" />
                  没问题，继续
                </button>
              </>
            )}
            {a.kind === 'item' && a.job_id && (
              <>
                <button type="button" onClick={() => void redo(a.job_id!)} className={PILL}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  重做这一个
                </button>
                {a.shot_id && (
                  <button type="button" onClick={() => void look(3)} className={PILL}>
                    <Pencil className="h-3.5 w-3.5" />
                    改改这个镜头
                  </button>
                )}
                {(a.shot_id || a.sheet) && <label className={`${PILL} cursor-pointer focus-within:border-[var(--accent)]`}>
                  <ImageUp className="h-3.5 w-3.5" />
                  换成我的素材
                  <input
                    type="file"
                    className="sr-only"
                    accept={a.shot_id ? 'video/*,image/*' : 'image/*'}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void (a.shot_id ? ownMedia(project.id, a.shot_id, file) : ownSheet(project.id, String(a.sheet), file));
                    }}
                  />
                </label>}
              </>
            )}
            {a.kind === 'check' && (
              <>
                {a.advice && (
                  <button type="button" data-testid="follow-advice" title={a.advice} onClick={() => void follow(a.shot_id!)} className={PILL}>
                    <Pencil className="h-3.5 w-3.5" />
                    照 AI 写的改了再拍
                  </button>
                )}
                <button type="button" data-testid="retake" onClick={() => void retake(a.shot_id!)} className={PILL}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  再拍一版
                </button>
                <button type="button" data-testid="keep-take" onClick={() => void selectTake(project.id, a.shot_id!, a.take_id!)} className={PILL}>
                  <Check className="h-3.5 w-3.5" />
                  就用这版
                </button>
              </>
            )}
            {a.kind === 'machine' && (
              <button type="button" onClick={() => navigate('/settings')} className={PILL}>
                <MonitorCheck className="h-3.5 w-3.5" />
                看看电脑
              </button>
            )}
            {a.kind === 'stopped' && <RunControls projectId={project.id} />}
          </div>
        </li>
      ))}
    </ul>
  );
};

/** 每个镜头、每张图现在在哪台电脑上、做到哪。 */
export const LiveBoard: React.FC<{ project: ProjectRecord; items: LiveItem[]; picked?: string; onPick?: (shotId: string) => void }> = ({ project, items, picked, onPick }) => {
  const { setToast, watchRun, submitShotGenerate } = useStudioStore();
  const now = useNow(items.some((i) => i.state === 'running'));
  const act = async (item: LiveItem, stop: boolean) => {
    if (!stop && item.shot_id && item.state === 'succeeded') return submitShotGenerate(project.id, item.shot_id); // 另出一版，原来那版留着
    try {
      await (stop ? narralumeApi.cancelJob(item.job_id) : narralumeApi.retryJob(item.job_id));
      void watchRun(project.id);
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  return (
    <ul data-testid="live-board" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      {items.map((item) => {
        const shot = project.shots?.find((s) => s.id === item.shot_id);
        const url = item.outputs[0] ? `/api/v1/assets/${item.outputs[0]}/content` : (shot?.preview_url ?? null);
        const running = item.state === 'running';
        const done = item.state === 'succeeded';
        const seconds = item.started_at ? ((item.ended_at ? Date.parse(item.ended_at) : now) - Date.parse(item.started_at)) / 1000 : 0;
        return (
          <li key={item.job_id} className={`group overflow-hidden rounded-xl border bg-[var(--surface)] ${running || (picked && picked === item.shot_id) ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)]'}`}>
            <div className="relative">
              <button type="button" disabled={!item.shot_id || !onPick} aria-label={`看${nameOf(item)}`} onClick={() => item.shot_id && onPick?.(item.shot_id)} className="block w-full disabled:cursor-default">
                <Frame src={url} alt={nameOf(item)} empty={running ? '画面正在出来' : (JOB_TEXT[item.state] ?? '')} className={`aspect-video w-full object-cover ${url && !done ? 'opacity-50' : ''}`} />
              </button>
              {running && (
                <div role="progressbar" aria-label={`${nameOf(item)}的进度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.progress === null ? undefined : Math.round(item.progress * 100)} className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
                  <div className={`h-full w-full origin-left bg-[var(--accent)] ${item.progress === null ? 'animate-pulse motion-reduce:animate-none' : ''}`} style={{ transform: `scaleX(${item.progress ?? 1})` }} />
                </div>
              )}
              {!JOB_ENDED.includes(item.state) && (
                <button type="button" aria-label={`停下${nameOf(item)}`} title="只停这一个，其他照做" onClick={() => void act(item, true)} className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white opacity-0 focus-visible:opacity-100 group-hover:opacity-100">
                  <Square className="h-3 w-3" />
                </button>
              )}
              {(done || item.state === 'failed' || item.state === 'cancelled') && (item.shot_id || item.sheet) && (
                <button type="button" aria-label={`重做${nameOf(item)}`} title="重做这一个" onClick={() => void act(item, false)} className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white opacity-0 focus-visible:opacity-100 group-hover:opacity-100">
                  <RotateCcw className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="space-y-0.5 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2 text-[13px] text-[var(--text)]">
                <span className="truncate font-medium">{nameOf(item)}</span>
                <span className="timecode shrink-0 text-[12px] text-[var(--muted)]">{running && item.progress !== null ? `${Math.round(item.progress * 100)}%` : done ? <Check className="h-3.5 w-3.5 text-[var(--accent)]" /> : null}</span>
              </div>
              <p className="truncate text-[12px] text-[var(--muted)]" title={item.reason ?? item.doing}>
                {running && `${item.machine?.name ?? ''} 已经做了 ${spell(seconds)}`}
                {done && `${item.machine?.name ?? ''} 用了 ${spell(seconds)}`}
                {!running && !done && (item.reason ?? JOB_TEXT[item.state])}
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
};

/** 盖在画面上的一条：这个镜头正在哪台电脑上做、做到哪。 */
export const ShotLive: React.FC<{ item?: LiveItem }> = ({ item }) => {
  const now = useNow(item?.state === 'running');
  const { setToast } = useStudioStore();
  if (!item || JOB_ENDED.includes(item.state)) return null;
  const percent = item.progress === null ? null : Math.round(item.progress * 100);
  return (
    <div data-testid="shot-live" className="absolute inset-x-3 top-3 space-y-2 rounded-xl bg-black/70 px-4 py-3 text-[13px] text-white">
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <Loader2 className={`h-4 w-4 shrink-0 ${item.state === 'running' ? 'animate-spin motion-reduce:animate-none' : ''}`} />
          <span className="truncate">
            {item.state === 'running' ? `${item.machine?.name ?? ''} 正在做${nameOf(item)}，已经 ${spell(item.started_at ? (now - Date.parse(item.started_at)) / 1000 : 0)}` : (item.reason ?? JOB_TEXT[item.state])}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-3">
          {percent !== null && <span className="timecode">{percent}%</span>}
          <button type="button" onClick={() => void narralumeApi.cancelJob(item.job_id).catch((err: Error) => setToast(err.message))} className="flex items-center gap-1.5 rounded-full border border-white/40 px-3 py-1 text-[12px] hover:border-white">
            <Square className="h-3 w-3" />
            停下
          </button>
        </span>
      </div>
      {percent !== null && (
        <div className="h-1 overflow-hidden rounded-full bg-white/20">
          <div className="h-full w-full origin-left bg-[var(--accent)]" style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
      )}
    </div>
  );
};

/** 还要多久：只按真做过的速度算，没有依据就直说。 */
export const timeLeft = (activity: ProjectActivity | undefined): string => {
  if (!activity) return '';
  if (activity.seconds_left !== null) return `按刚才的速度，这一步大约还要 ${spell(activity.seconds_left)}`;
  return activity.items.some((i) => i.state === 'running') ? '第一次做这种活，做完一个就能估出还要多久' : '';
};
