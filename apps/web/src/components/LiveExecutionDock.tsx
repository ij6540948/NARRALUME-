import React, { useEffect, useState } from 'react';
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
  defaultMinimized?: boolean;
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
  rationale?: string;
  capabilities?: string[];
  deliverablesSummary?: string;
  qcSummary?: string;
  nextStep?: string;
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
 * Flagship Floating Cinema Director Execution & Human-Intervention Control Bar.
 * Floats crisply above the bottom edge (responsive across Desktop, iPad, and Mobile) whenever
 * Auto-Produce, AI-Assisted, or Guided generation runs, providing immediate Start / Pause /
 * Approve / Take Over / Retry / Stop controls and live visual progress inspection.
 */
export const LiveExecutionDock: React.FC<LiveExecutionDockProps> = ({
  visible = true,
  defaultMinimized = false,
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
  rationale,
  capabilities = [],
  deliverablesSummary,
  qcSummary,
  nextStep,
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
  const [minimized, setMinimized] = useState(defaultMinimized);

  useEffect(() => {
    if (isRunning || isPaused || isWaitingApproval || hasFailed) {
      setMinimized(false);
    }
  }, [isRunning, isPaused, isWaitingApproval, hasFailed]);

  // Only render the floating execution dock when a run is genuinely active, paused, waiting approval, or failed
  // Never obstruct Assisted/Auto canvases with an idle floating pill!
  const isActivelyRelevant = isRunning || isPaused || isWaitingApproval || hasFailed;
  if (!visible || !isActivelyRelevant) return null;

  if (minimized) {
    return (
      <button
        type="button"
        data-testid="live-execution-dock"
        onClick={() => setMinimized(false)}
        className="fixed bottom-[70px] right-4 z-40 flex items-center gap-2 rounded-full border border-white/16 bg-[#141413]/92 px-3.5 py-1.5 text-[11.5px] font-medium text-white shadow-[var(--shadow-float)] backdrop-blur-2xl transition hover:border-white/35 md:bottom-4"
      >
        <span className="relative flex h-2 w-2">
          {isRunning && !isPaused && (
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--cinema-mark)] opacity-75" />
          )}
          <span
            className={`relative inline-flex h-2 w-2 rounded-full ${
              isRunning && !isPaused
                ? 'bg-[var(--cinema-mark)]'
                : isPaused
                  ? 'bg-sky-400'
                  : 'bg-emerald-400'
            }`}
          />
        </span>
        <span>{modeLabel} · 展开导演控制台</span>
        <ChevronUp className="h-3.5 w-3.5 text-white/60" />
      </button>
    );
  }

  const hasKnownPct = typeof progressPct === 'number' && !Number.isNaN(progressPct);
  const pct = hasKnownPct ? Math.max(0, Math.min(100, progressPct)) : 0;

  return (
    <div
      data-testid="live-execution-dock"
      className="fixed bottom-[70px] right-4 z-40 w-[min(560px,calc(100vw-24px))] overflow-hidden rounded-2xl border border-white/15 bg-[#121211]/92 text-white shadow-[0_24px_64px_-12px_rgba(0,0,0,0.82)] backdrop-blur-2xl transition-all md:bottom-4 md:right-4"
    >
      {/* Razor-thin honest cinema illumination progress rail (indeterminate pulse when exact % unknown) */}
      <div className="relative h-[2.5px] w-full overflow-hidden bg-white/10">
        {!hasKnownPct && isRunning && !isPaused ? (
          <div className="cinema-sweep h-full w-1/3 animate-pulse bg-white/85" />
        ) : (
          <div
            style={{ width: `${pct}%` }}
            className={`h-full transition-all duration-500 ${
              hasFailed
                ? 'bg-red-500'
                : isPaused
                  ? 'bg-sky-400'
                  : isRunning
                    ? 'cinema-sweep bg-white'
                    : pct >= 100
                      ? 'bg-emerald-400'
                      : 'bg-white/30'
            }`}
          />
        )}
      </div>

      {/* Expandable live stage, AI transparency brief & task queue inspection drawer */}
      {expanded && (
        <div className="space-y-3 border-b border-white/10 px-4 py-3.5 text-[12px]">
          {(rationale || capabilities.length > 0 || deliverablesSummary || qcSummary || nextStep) && (
            <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-[11.5px]">
              {rationale && (
                <div className="leading-relaxed text-white/88">
                  <span className="font-semibold text-white">AI 决策依据：</span>
                  <span className="text-white/75">{rationale}</span>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/65">
                {capabilities.length > 0 && (
                  <span>调用能力：{capabilities.slice(0, 4).join(' · ')}</span>
                )}
                {deliverablesSummary && <span>已产出：{deliverablesSummary}</span>}
                {qcSummary && <span>质检：{qcSummary}</span>}
                {nextStep && <span className="text-white/90">下一步：{nextStep}</span>}
              </div>
            </div>
          )}
          {stages.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {stages.map((st, idx) => (
                <React.Fragment key={st.id}>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium ${
                      st.state === 'done'
                        ? 'bg-emerald-500/18 text-emerald-300'
                        : st.state === 'active'
                          ? 'bg-white/16 text-white ring-1 ring-white/35'
                          : st.state === 'paused'
                            ? 'bg-sky-500/18 text-sky-300'
                            : st.state === 'failed'
                              ? 'bg-red-500/20 text-red-300'
                              : 'bg-white/[0.06] text-white/55'
                    }`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    <span>{st.label}</span>
                  </span>
                  {idx < stages.length - 1 && <span className="text-white/25">→</span>}
                </React.Fragment>
              ))}
            </div>
          )}

          {jobs.length > 0 && (
            <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
              {jobs.slice(0, 8).map((jb) => (
                <div
                  key={jb.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-white/92">{jb.title}</span>
                    <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10.5px] text-white/65">
                      {jb.status}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5 text-[11px]">
                    {onRetryJob && (
                      <button
                        type="button"
                        onClick={() => onRetryJob(jb.id)}
                        className="flex items-center gap-1 text-white/85 hover:text-white hover:underline"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>重试</span>
                      </button>
                    )}
                    {onCancelJob && !['succeeded', 'canceled', 'cancelled', 'failed'].includes(jb.stateRaw.toLowerCase()) && (
                      <button
                        type="button"
                        onClick={() => onCancelJob(jb.id)}
                        className="flex items-center gap-1 text-red-300 hover:text-red-200 hover:underline"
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

      {/* Main Director Visual Control Console */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 md:px-4">
        {/* Left: Cinema Frame Preview + Live Status + Inline Stage Dots */}
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="relative h-11 w-[72px] shrink-0 overflow-hidden rounded-lg border border-white/15 bg-black">
            <MediaPreview compact src={previewUrl} alt={statusTitle} className="h-full w-full object-cover" />
            {isRunning && !isPaused && (
              <span className="absolute right-1 top-1 flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--cinema-mark)] opacity-80" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--cinema-mark)]" />
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                  isWaitingApproval
                    ? 'bg-white text-[#111110]'
                    : isPaused
                      ? 'bg-sky-400/20 text-sky-200'
                      : hasFailed
                        ? 'bg-red-500/25 text-red-200'
                        : isRunning
                          ? 'bg-[var(--cinema-mark)]/25 text-red-100'
                          : 'bg-white/12 text-white/80'
                }`}
              >
                {isRunning && !isPaused && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                <span>{modeLabel}</span>
              </span>
              <span className="truncate text-[13px] font-semibold text-white">{statusTitle}</span>
              {typeof progressPct === 'number' && (
                <span className="timecode rounded-full bg-white/12 px-2 py-0.5 text-[11px] font-semibold text-white">
                  {progressPct}%
                </span>
              )}
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-2.5">
              {statusSubtitle && <span className="min-w-0 flex-1 truncate text-[11px] text-white/62">{statusSubtitle}</span>}
              {stages.length > 0 && (
                <div className="hidden shrink-0 items-center gap-1 lg:flex">
                  {stages.slice(0, 6).map((st) => (
                    <span
                      key={st.id}
                      title={`${st.label} (${st.state})`}
                      className={`h-1.5 rounded-full transition-all ${
                        st.state === 'done'
                          ? 'w-3 bg-emerald-400'
                          : st.state === 'active'
                            ? 'w-5 bg-white'
                            : st.state === 'paused'
                              ? 'w-3 bg-sky-400'
                              : st.state === 'failed'
                                ? 'w-3 bg-red-400'
                                : 'w-1.5 bg-white/25'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right: Tactile Pop-Out Commercial Control Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          {isWaitingApproval && onApprove && (
            <button
              type="button"
              data-testid="dock-approve-btn"
              onClick={onApprove}
              className="flex items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-[12px] font-semibold text-[#111110] shadow-md transition hover:bg-[#EFECE5]"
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
              className="flex items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-[12px] font-semibold text-[#111110] shadow-md transition hover:bg-[#EFECE5]"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>{isPaused ? '继续执行' : '开始执行'}</span>
            </button>
          )}

          {isRunning && !isPaused && onPause && (
            <button
              type="button"
              data-testid="dock-pause-btn"
              onClick={onPause}
              className="flex items-center gap-1.5 rounded-full border border-sky-400/55 bg-sky-400/18 px-3.5 py-1.5 text-[12px] font-semibold text-sky-200 transition hover:bg-sky-400/28"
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
              className="flex items-center gap-1.5 rounded-full border border-white/18 bg-white/10 px-3 py-1.5 text-[12px] font-medium text-white transition hover:border-white/40 hover:bg-white/18"
            >
              <Hand className="h-3.5 w-3.5" />
              <span>随时接管</span>
            </button>
          )}

          {onRetry && (hasFailed || isPaused) && (
            <button
              type="button"
              data-testid="dock-retry-btn"
              onClick={onRetry}
              className="flex items-center gap-1 rounded-full border border-white/16 bg-white/[0.06] px-3 py-1.5 text-[12px] text-white/90 transition hover:border-white/35"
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
              className="flex items-center gap-1 rounded-full border border-red-400/40 bg-red-500/16 px-3 py-1.5 text-[12px] text-red-200 transition hover:bg-red-500/28"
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
              className="flex h-7 w-7 items-center justify-center rounded-full border border-white/14 bg-white/[0.06] text-white/75 transition hover:border-white/35 hover:text-white"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
          )}

          {(stages.length > 0 || jobs.length > 0) && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? '收起实时进度详情' : '展开实时进度详情'}
              className="flex items-center gap-1 rounded-full border border-white/14 bg-white/[0.06] px-2.5 py-1.5 text-[11.5px] text-white/80 transition hover:border-white/35 hover:text-white"
            >
              <span>{expanded ? '收起' : '进度'}</span>
              {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setMinimized(true)}
            title="最小化导演控制台"
            aria-label="最小化悬浮控制台"
            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/14 bg-white/[0.06] text-white/65 transition hover:border-white/35 hover:text-white"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
