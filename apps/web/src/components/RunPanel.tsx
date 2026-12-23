import React from 'react';
import { Check, CircleAlert, Clock, Hand, Loader2, MessageSquareShare, Pause, Play, RotateCcw, Square } from 'lucide-react';

import { HandoffDialog } from './HandoffDialog';
import { LiveBoard, NeedsYou, NowWriting, timeLeft } from './LiveStage';
import { useActivity } from '@/lib/useActivity';
import { RUN_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { JobRecord, ProjectRecord, WorkflowRunState } from '@/lib/types';

export const JOB_TEXT: Record<string, string> = { queued: '排队中', WAITING_DEVICE: '等电脑上线', leased: '马上开始', running: '进行中', retry_wait: '稍后重试', paused: '已暂停', failed: '没有做成', cancelled: '已取消' };
/** 任务现在到哪了。 */
export const jobText = (job?: JobRecord) => (job && JOB_TEXT[job.state] ? `${JOB_TEXT[job.state]}${job.state === 'running' && job.progress ? ` ${Math.round(job.progress * 100)}%` : ''}` : '');

export const STATE_NAMES: Record<string, string> = {
  QUEUED: '等待开始',
  RUNNING: '进行中',
  WAITING_APPROVAL: '等你确认',
  PAUSED: '已暂停',
  FAILED: '没有完成',
  CANCELED: '已停止',
  SUCCEEDED: '已完成',
};
const BUTTON = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]';

const StepIcon: React.FC<{ state: string }> = ({ state }) => {
  if (state === 'SUCCEEDED') return <Check className="h-4 w-4 text-[var(--accent)]" />;
  if (state === 'RUNNING') return <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)] motion-reduce:animate-none" />;
  if (state === 'FAILED') return <CircleAlert className="h-4 w-4 text-[var(--warning)]" />;
  return <Clock className="h-4 w-4 text-[var(--muted-dim)]" />;
};

/** 流程最近一次出错的原因。 */
export const failureOf = (run?: WorkflowRunState): string => {
  if (run?.state !== 'FAILED') return '';
  const log = [...run.logs].reverse().find((l) => l.level === 'error');
  return log?.message.replace(/^.*?FAILED\s*/, '') ?? '';
};

/** 暂停、继续、停止、重来，所有长任务都用这一组。 */
export const RunControls: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { workflowRuns, pauseRun, resumeRun, stopRun, restartFromStep } = useStudioStore();
  const run = workflowRuns[projectId];
  if (!run) return null;
  const ended = RUN_ENDED.includes(run.state);
  const broken = run.steps.find((s) => s.state === 'FAILED' || s.state === 'CANCELED') ?? run.steps.find((s) => s.state !== 'SUCCEEDED');
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!ended && run.state !== 'PAUSED' && (
        <button type="button" data-testid="run-pause" onClick={() => void pauseRun(projectId)} className={BUTTON}>
          <Pause className="h-3.5 w-3.5" />
          <span>暂停</span>
        </button>
      )}
      {(run.state === 'PAUSED' || run.state === 'FAILED' || run.state === 'CANCELED') && (
        <button type="button" data-testid="run-resume" onClick={() => void resumeRun(projectId)} className={BUTTON}>
          <Play className="h-3.5 w-3.5" />
          <span>接着做</span>
        </button>
      )}
      {!ended && (
        <button type="button" data-testid="run-stop" onClick={() => void stopRun(projectId)} className={BUTTON}>
          <Square className="h-3.5 w-3.5" />
          <span>停止</span>
        </button>
      )}
      {run.state === 'FAILED' && broken?.ai && (
        <HandoffDialog projectId={projectId}>
          <button type="button" data-testid="run-handoff" className={BUTTON}>
            <MessageSquareShare className="h-3.5 w-3.5" />
            <span>自己找 AI 写</span>
          </button>
        </HandoffDialog>
      )}
      {ended && broken && (
        <button type="button" data-testid="run-redo" onClick={() => void restartFromStep(projectId, broken.step_id)} className={BUTTON}>
          <RotateCcw className="h-3.5 w-3.5" />
          <span>重做“{broken.title}”</span>
        </button>
      )}
    </div>
  );
};

/** 在后面某一步之前先停下来给自己看，随时能加能去。 */
export const Checkpoint: React.FC<{ projectId: string; stepId: string }> = ({ projectId, stepId }) => {
  const { workflowRuns, setCheckpoint } = useStudioStore();
  const run = workflowRuns[projectId];
  const step = run?.steps.find((s) => s.step_id === stepId);
  if (!run || !step || RUN_ENDED.includes(run.state) || step.state !== 'QUEUED') return null;
  return (
    <button type="button" aria-pressed={Boolean(step.needs_approval)} data-testid={`checkpoint-${stepId}`} title="这一步开始之前先停下，等你点继续" onClick={() => void setCheckpoint(projectId, stepId, !step.needs_approval)} className={`flex items-center gap-1.5 text-[12px] ${step.needs_approval ? 'text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}>
      <Hand className="h-3.5 w-3.5" />
      {step.needs_approval ? '开始前会先问你' : '开始前先问我'}
    </button>
  );
};

/** 制作现场：每一步做到哪、AI 正在写什么、哪个镜头在哪台电脑上、哪里等你拿主意。 */
export const RunPanel: React.FC<{ project: ProjectRecord; title: string; hint?: string; board?: boolean }> = ({ project, title, hint, board = true }) => {
  const run = useStudioStore((s) => s.workflowRuns[project.id]);
  const activity = useActivity(project.id);
  if (!run) return null;
  const left = timeLeft(activity);
  return (
    <section className="space-y-4" data-testid="run-panel">
      <NeedsYou project={project} items={activity?.attention ?? []} />
      <div className="surface-card space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[17px] font-semibold text-[var(--text)]">{title}</h2>
            {(left || hint) && <p className="mt-1 text-[13px] text-[var(--muted)]">{left || hint}</p>}
          </div>
          {run.state !== 'FAILED' && <RunControls projectId={project.id} />}
        </div>
        <ol className="flex flex-wrap items-center gap-x-6 gap-y-2.5">
          {run.steps.map((s) => (
            <li key={s.step_id} className="flex items-center gap-2 text-[13px]">
              <StepIcon state={s.state} />
              <span className={s.state === 'QUEUED' ? 'text-[var(--muted)]' : 'text-[var(--text)]'}>{s.title}</span>
              <Checkpoint projectId={project.id} stepId={s.step_id} />
            </li>
          ))}
        </ol>
        {activity?.writing && <NowWriting writing={activity.writing} className="h-[46vh] min-h-[300px]" />}
        {run.state === 'PAUSED' && activity?.writing && <p className="text-[12.5px] text-[var(--muted)]">已经按下暂停：AI 写完手上这一段就停，不会往下做。</p>}
      </div>
      {board && activity && activity.items.length > 0 && <LiveBoard project={project} items={activity.items} />}
    </section>
  );
};
