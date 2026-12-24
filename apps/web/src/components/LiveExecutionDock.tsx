import React, { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Hand,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
} from 'lucide-react';

import { MediaPreview } from './MediaPreview';

export interface LiveDockStage {
  id: string;
  label: string;
  state: 'done' | 'active' | 'paused' | 'waiting' | 'failed' | 'pending';
}

export interface LiveDockJobItem {
  id: string;
  title: string;
  status: string;
  stateRaw: string;
}

interface LiveExecutionDockProps {
  visible?: boolean;
  modeLabel: string;
  statusTitle: string;
  statusSubtitle?: string;
  previewUrl?: string | null;
  progressPct?: number | null;
  isRunning?: boolean;
  isPaused?: boolean;
  isWaitingApproval?: boolean;
  hasFailed?: boolean;
  stages?: LiveDockStage[];
  jobs?: LiveDockJobItem[];
  onStartOrResume?: () => void;
  onPause?: () => void;
  onApprove?: () => void;
  onTakeover?: () => void;
  onRetry?: () => void;
  onStop?: () => void;
  onOpenSettings?: () => void;
  onRetryJob?: (jobId: string) => void;
  onCancelJob?: (jobId: string) => void;
}

/**
 * Commercial floating visual execution & human-intervention control dock.
 * Pops out cleanly during Auto-Produce, AI-Assisted, and Guided generation so creators
 * can visually inspect live progress and click Start / Pause / Approve / Take Over / Retry / Stop at any moment.
 */
export const LiveExecutionDock: React.FC<LiveExecutionDockProps> = ({
  visible = true,
  modeLabel,
  statusTitle,
  statusSubtitle,
  previewUrl,
  progressPct,
  isRunning = false,
  isPaused = false,
  isWaitingApproval = false,
  hasFailed = false,
  stages = [],
  jobs = [],
  onStartOrResume,
  onPause,
  onApprove,
  onTakeover,
  onRetry,
  onStop,
  onOpenSettings,
  onRetryJob,
  onCancelJob,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [minimized, setMinimized] = useState(false);

  if (!visible) return null;

  if (minimized) {
    return (
      <button
        type="button"
        data-testid="live-execution-dock"
        onClick={() => setMinimized(false)}
        className="fixed bottom-4 right-6 z-40 flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--glass-bg)] px-4 py-2 text-[12px] font-medium text-[var(--text)] shadow-[var(--shadow-float)] backdrop-blur-xl hover:border-[var(--accent)]"
      >
        <span className={`h-2 w-2 rounded-full ${isRunning && !isPaused ? 'animate-pulse bg-[var(--accent)]' : isPaused ? 'bg-[var(--warning)]' : 'bg-[var(--success)]'}`} />
        <span>{modeLabel} · 展开运行控制台</span>
        <ChevronUp className="h-3.5 w-3.5 text-[var(--muted)]" />
      </button>
    );
  }

  const badgeTone = isWaitingApproval
    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
    : isPaused
      ? 'border-[var(--warning)]/60 bg-[var(--warning)]/15 text-[var(--warning)]'
      : hasFailed
        ? 'border-[var(--error)]/60 bg-[var(--error)]/15 text-[var(--error)]'
        : isRunning
          ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]'
          : 'border-[var(--border)] bg-[var(--surface-raised)] text-[var(--muted)]';

  return (
    <div
      data-testid="live-execution-dock"
      className="fixed bottom-4 left-[calc(68px+(100vw-68px)/2)] z-40 w-[min(920px,calc(100vw-96px))] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--glass-bg)] shadow-[var(--shadow-float)] backdrop-blur-xl transition-all"
    >
      {/* Razor-thin architectural progress rail across top edge */}
      <div className="h-[2.5px] w-full bg-[var(--surface-raised)]">
        <div
          style={{ width: `${typeof progressPct === 'number' ? Math.max(4, Math.min(100, progressPct)) : isRunning ? 35 : 0}%` }}
          className={`h-full transition-all duration-500 ${
            hasFailed
              ? 'bg-[var(--error)]'
              : isPaused
                ? 'bg-[var(--warning)]'
                : 'bg-[var(--accent)]'
          } ${isRunning && !isPaused ? 'animate-pulse' : ''}`}
        />
      </div>
      {/* Expanded live stage & task queue drawer */}
      {expanded && (
        <div className="space-y-3 border-b border-[var(--border-subtle)] px-4 py-3.5 text-[12px]">
          {stages.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {stages.map((st, idx) => (
                <React.Fragment key={st.id}>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium ${
                      st.state === 'done'
                        ? 'bg-[var(--success)]/15 text-[var(--success)]'
                        : st.state === 'active'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/50'
                          : st.state === 'paused'
                            ? 'bg-[var(--warning)]/15 text-[var(--warning)]'
                            : st.state === 'failed'
                              ? 'bg-[var(--error)]/15 text-[var(--error)]'
                              : 'bg-[var(--bg)]/70 text-[var(--muted)]'
                    }`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    <span>{st.label}</span>
                  </span>
                  {idx < stages.length - 1 && <span className="text-[var(--muted-dim)]">→</span>}
                </React.Fragment>
              ))}
            </div>
          )}

          {jobs.length > 0 && (
            <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
              {jobs.slice(0, 8).map((jb) => (
                <div
                  key={jb.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-3 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-[var(--text)]">{jb.title}</span>
                    <span className="shrink-0 rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                      {jb.status}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-[11px]">
                    {onRetryJob && (
                      <button
                        type="button"
                        onClick={() => onRetryJob(jb.id)}
                        className="flex items-center gap-1 text-[var(--accent)] hover:underline"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>重试</span>
                      </button>
                    )}
                    {onCancelJob && !['succeeded', 'canceled', 'cancelled', 'failed'].includes(jb.stateRaw.toLowerCase()) && (
                      <button
                        type="button"
                        onClick={() => onCancelJob(jb.id)}
                        className="flex items-center gap-1 text-[var(--error)] hover:underline"
                      >
                        <Square className="h-2.5 w-2.5" />
                        <span>取消</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Sticky Visual Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        {/* Left: Live thumbnail + Status + Progress */}
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="relative h-11 w-18 shrink-0 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#151515]">
            <MediaPreview compact src={previewUrl} alt={statusTitle} className="h-full w-full object-cover" />
            {isRunning && !isPaused && (
              <span className="absolute right-1 top-1 flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--accent)] opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${badgeTone}`}>
                {isRunning && !isPaused && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>{modeLabel}</span>
              </span>
              <span className="truncate text-[13.5px] font-semibold text-[var(--text)]">{statusTitle}</span>
              {typeof progressPct === 'number' && (
                <span className="timecode rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                  {progressPct}%
                </span>
              )}
            </div>
            {statusSubtitle && (
              <div className="mt-0.5 truncate text-[11.5px] text-[var(--muted)]">{statusSubtitle}</div>
            )}
          </div>
        </div>

        {/* Right: Pop-Out Intuitive Control Buttons (Start / Pause / Approve / Take Over / Retry / Stop) */}
        <div className="flex flex-wrap items-center gap-1.5">
          {isWaitingApproval && onApprove && (
            <button
              type="button"
              data-testid="dock-approve-btn"
              onClick={onApprove}
              className="btn-iris flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>批准并继续</span>
            </button>
          )}

          {(!isRunning || isPaused) && !isWaitingApproval && onStartOrResume && (
            <button
              type="button"
              data-testid="dock-start-btn"
              onClick={onStartOrResume}
              className="btn-iris flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{isPaused ? '继续运行' : '开始执行'}</span>
            </button>
          )}

          {isRunning && !isPaused && onPause && (
            <button
              type="button"
              data-testid="dock-pause-btn"
              onClick={onPause}
              className="flex items-center gap-1.5 rounded-full border border-[var(--warning)]/60 bg-[var(--warning)]/15 px-3.5 py-1.5 text-[12px] font-medium text-[var(--warning)] hover:bg-[var(--warning)]/25"
            >
              <Pause className="h-3.5 w-3.5" />
              <span>暂停</span>
            </button>
          )}

          {onTakeover && (
            <button
              type="button"
              data-testid="dock-takeover-btn"
              onClick={onTakeover}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
            >
              <Hand className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>随时接管</span>
            </button>
          )}

          {onRetry && (hasFailed || isPaused) && (
            <button
              type="button"
              data-testid="dock-retry-btn"
              onClick={onRetry}
              className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重试</span>
            </button>
          )}

          {onStop && (isRunning || isPaused || isWaitingApproval) && (
            <button
              type="button"
              data-testid="dock-stop-btn"
              onClick={onStop}
              className="flex items-center gap-1 rounded-full border border-[var(--error)]/45 bg-[var(--error)]/10 px-3 py-1.5 text-[12px] text-[var(--error)] hover:bg-[var(--error)]/20"
            >
              <Square className="h-3 w-3" />
              <span>停止</span>
            </button>
          )}

          {onOpenSettings && (
            <button
              type="button"
              title="调整运行设置"
              onClick={onOpenSettings}
              className="flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          )}

          {(stages.length > 0 || jobs.length > 0) && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? '收起实时进度详情' : '展开实时进度详情'}
              className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
            >
              <span>{expanded ? '收起' : '进度'}</span>
              {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setMinimized(true)}
            title="最小化运行控制台，避免遮挡下方画布"
            aria-label="最小化悬浮控制台"
            className="flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
