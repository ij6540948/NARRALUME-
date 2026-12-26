import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Eye,
  Hand,
  Layers,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
} from 'lucide-react';

export interface AiDeliverableItem {
  id: string;
  label: string;
  meta?: string;
  ready?: boolean;
  onClick?: () => void;
}

export interface AiQcSnapshot {
  status: 'pass' | 'warn' | 'fail' | 'pending';
  headline: string;
  detail?: string;
  reworkCount?: number;
  onInspectQc?: () => void;
  onRetryFailed?: () => void;
}

export interface AiNextStepItem {
  id: string;
  label: string;
  active?: boolean;
  onClick?: () => void;
}

export interface AiProcessVisibilityProps {
  variant: 'workbench' | 'director';
  testId?: string;
  title: string;
  statusTone: 'running' | 'paused' | 'waiting' | 'failed' | 'done' | 'ready';
  statusBadge: string;
  currentAction: string;
  rationale: string;
  latestTrace?: string | null;
  capabilities: string[];
  engineNote?: string;
  deliverables: AiDeliverableItem[];
  qc: AiQcSnapshot;
  nextSteps: AiNextStepItem[];
  warnings?: string[];
  defaultExpanded?: boolean;
  autoExpandWhenActive?: boolean;
  isRunning?: boolean;
  isPaused?: boolean;
  isWaitingApproval?: boolean;
  hasFailed?: boolean;
  onStartOrResume?: () => void;
  onPause?: () => void;
  onApprove?: () => void;
  onStop?: () => void;
  onTakeover?: () => void;
  onRetry?: () => void;
  onEditCurrent?: () => void;
  editCurrentLabel?: string;
}

const TONE_DOT: Record<AiProcessVisibilityProps['statusTone'], string> = {
  running: 'bg-[var(--accent)]',
  paused: 'bg-sky-500',
  waiting: 'bg-sky-500',
  failed: 'bg-rose-500',
  done: 'bg-emerald-500',
  ready: 'bg-[var(--muted-dim)]',
};

const TONE_BADGE: Record<AiProcessVisibilityProps['statusTone'], string> = {
  running: 'bg-[var(--accent-soft)] text-[var(--accent)]',
  paused: 'bg-sky-500/12 text-sky-600 dark:text-sky-300',
  waiting: 'bg-sky-500/12 text-sky-600 dark:text-sky-300',
  failed: 'bg-rose-500/12 text-rose-600 dark:text-rose-300',
  done: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
  ready: 'bg-[var(--surface-raised)] text-[var(--muted)]',
};

/**
 * Unified Commercial AI Full-Process Visibility Panel (v4.0 Hairline Architecture).
 * Naturally weaves AI planning, reasoning, invoked specialist capabilities, clickable
 * intermediate deliverables, QC/rework status, upcoming steps, and direct human
 * intervention controls (Pause / Resume / Stop / Takeover / Edit) into studio workbenches.
 */
export const AiProcessVisibilityPanel: React.FC<AiProcessVisibilityProps> = ({
  variant,
  testId,
  title,
  statusTone,
  statusBadge,
  currentAction,
  rationale,
  latestTrace,
  capabilities,
  engineNote,
  deliverables,
  qc,
  nextSteps,
  warnings = [],
  defaultExpanded = variant === 'workbench',
  autoExpandWhenActive = false,
  isRunning = false,
  isPaused = false,
  isWaitingApproval = false,
  hasFailed = false,
  onStartOrResume,
  onPause,
  onApprove,
  onStop,
  onTakeover,
  onRetry,
  onEditCurrent,
  editCurrentLabel = '修改当前步',
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    if (autoExpandWhenActive && (isRunning || isPaused || isWaitingApproval || hasFailed)) {
      setExpanded(true);
    }
  }, [autoExpandWhenActive, isRunning, isPaused, isWaitingApproval, hasFailed]);

  const showActiveControls = isRunning || isPaused || isWaitingApproval || hasFailed;

  if (variant === 'director') {
    const readyCount = deliverables.filter((d) => d.ready).length;
    const firstNext = nextSteps[0]?.label || '按需继续对话或切入精剪';

    return (
      <section
        data-testid={testId || 'assisted-ai-process-bar'}
        className="mb-2.5 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/75"
      >
        {/* Compact 2-Line Live Co-Creation Strip */}
        <div className="px-2.5 py-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="relative flex h-2 w-2 shrink-0">
                {isRunning && !isPaused && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--accent)] opacity-70" />
                )}
                <span className={`relative inline-flex h-2 w-2 rounded-full ${TONE_DOT[statusTone]}`} />
              </span>
              <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${TONE_BADGE[statusTone]}`}>
                {statusBadge}
              </span>
              <span className="truncate text-[11.5px] font-medium text-[var(--text)]" title={currentAction}>
                {currentAction}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isRunning && !isPaused && onPause && (
                <button
                  type="button"
                  data-testid="director-inline-pause-btn"
                  onClick={onPause}
                  className="inline-flex items-center gap-0.5 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10.5px] font-medium text-sky-600 transition hover:bg-sky-500/20 dark:text-sky-300"
                >
                  <Pause className="h-2.5 w-2.5" />
                  <span>暂停</span>
                </button>
              )}
              {isPaused && onStartOrResume && (
                <button
                  type="button"
                  data-testid="director-inline-resume-btn"
                  onClick={onStartOrResume}
                  className="inline-flex items-center gap-0.5 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--on-accent)] transition hover:opacity-90"
                >
                  <Play className="h-2.5 w-2.5" />
                  <span>继续</span>
                </button>
              )}
              {(isRunning || isPaused) && onStop && (
                <button
                  type="button"
                  data-testid="director-inline-stop-btn"
                  onClick={onStop}
                  className="inline-flex items-center gap-0.5 rounded-full border border-rose-500/35 bg-rose-500/10 px-2 py-0.5 text-[10.5px] font-medium text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-300"
                >
                  <Square className="h-2.5 w-2.5" />
                  <span>停止</span>
                </button>
              )}
              {hasFailed && onRetry && (
                <button
                  type="button"
                  data-testid="director-inline-retry-btn"
                  onClick={onRetry}
                  className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>重试</span>
                </button>
              )}
              <button
                type="button"
                data-testid="director-process-toggle-btn"
                onClick={() => setExpanded((v) => !v)}
                className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10.5px] text-[var(--muted)] transition hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                aria-expanded={expanded}
              >
                <Eye className="h-3 w-3" />
                <span>{expanded ? '收起' : '透视'}</span>
                {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            </div>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-[var(--muted)]">
            <span className="truncate">
              能力：{capabilities.slice(0, 2).join(' · ') || '分镜导演'}
            </span>
            <span className="text-[var(--border)]">·</span>
            <span>
              产出：{readyCount}/{deliverables.length} 项就绪
            </span>
            <span className="text-[var(--border)]">·</span>
            <span className="truncate text-[var(--text)]/80">下一步：{firstNext}</span>
          </div>
        </div>

        {/* Expanded Full Director Transparency Details */}
        {expanded && (
          <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--surface)]/55 px-2.5 py-2 text-[11px]">
            <div>
              <div className="mb-0.5 text-[10px] font-semibold text-[var(--muted)]">决策依据（为什么这样规划）</div>
              <p className="leading-relaxed text-[var(--text)]">{rationale}</p>
            </div>

            {warnings.length > 0 && (
              <div className="space-y-0.5 rounded-lg border border-sky-500/25 bg-sky-500/[0.06] px-2 py-1.5 text-[10.5px] text-[var(--text)]">
                <div className="font-semibold text-sky-600 dark:text-sky-300">连续性与返工提示</div>
                {warnings.slice(0, 2).map((w, i) => (
                  <div key={i} className="truncate">· {w}</div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] font-semibold text-[var(--muted)]">调用能力：</span>
              {capabilities.map((cap) => (
                <span
                  key={cap}
                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[10px] text-[var(--text)]"
                >
                  {cap}
                </span>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] font-semibold text-[var(--muted)]">中间成果：</span>
              {deliverables.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  disabled={!item.onClick}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] transition ${
                    item.ready
                      ? 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-transparent text-[var(--muted)]'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${item.ready ? 'bg-emerald-500' : 'bg-[var(--muted-dim)]'}`} />
                  <span>{item.label}</span>
                  {item.meta && <span className="text-[var(--muted)]">{item.meta}</span>}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex min-w-0 items-center gap-1.5 text-[10.5px]">
                {qc.status === 'fail' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0 text-rose-500" />
                ) : qc.status === 'pass' ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
                ) : (
                  <ShieldCheck className="h-3 w-3 shrink-0 text-[var(--muted)]" />
                )}
                <span className="truncate text-[var(--muted)]">{qc.headline}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {onEditCurrent && (
                  <button
                    type="button"
                    onClick={onEditCurrent}
                    className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    {editCurrentLabel}
                  </button>
                )}
                {onTakeover && (
                  <button
                    type="button"
                    data-testid="director-inline-takeover-btn"
                    onClick={onTakeover}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <Hand className="h-2.5 w-2.5" />
                    <span>人工接管</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </section>
    );
  }

  // variant === 'workbench' (AutoProduce / Multi-Stage Pipeline Transparency Board)
  return (
    <section
      data-testid={testId || 'auto-ai-process-panel'}
      className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)]/80"
    >
      {/* Calm Hairline Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="relative flex h-2 w-2 shrink-0">
            {isRunning && !isPaused && (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--accent)] opacity-75" />
            )}
            <span className={`relative inline-flex h-2 w-2 rounded-full ${TONE_DOT[statusTone]}`} />
          </span>
          <span className="text-[12.5px] font-semibold text-[var(--text)]">{title}</span>
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${TONE_BADGE[statusTone]}`}>
            {isRunning && !isPaused && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
            <span>{statusBadge}</span>
          </span>
          {!expanded && (
            <span className="hidden truncate text-[12px] text-[var(--muted)] lg:inline">
              {currentAction}
              {nextSteps[0] ? ` · 下一步：${nextSteps[0].label}` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {showActiveControls && (
            <>
              {isWaitingApproval && onApprove && (
                <button
                  type="button"
                  onClick={onApprove}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--on-accent)] hover:opacity-90"
                >
                  <CheckCircle2 className="h-3 w-3" />
                  <span>批准继续</span>
                </button>
              )}
              {isRunning && !isPaused && onPause && (
                <button
                  type="button"
                  onClick={onPause}
                  className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-600 hover:bg-sky-500/20 dark:text-sky-300"
                >
                  <Pause className="h-3 w-3" />
                  <span>暂停</span>
                </button>
              )}
              {isPaused && onStartOrResume && (
                <button
                  type="button"
                  onClick={onStartOrResume}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--on-accent)] hover:opacity-90"
                >
                  <Play className="h-3 w-3" />
                  <span>继续</span>
                </button>
              )}
              {onStop && (
                <button
                  type="button"
                  onClick={onStop}
                  className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
                >
                  <Square className="h-2.5 w-2.5" />
                  <span>停止</span>
                </button>
              )}
            </>
          )}
          {onEditCurrent && (
            <button
              type="button"
              onClick={onEditCurrent}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
            >
              {editCurrentLabel}
            </button>
          )}
          <button
            type="button"
            data-testid="auto-process-toggle-btn"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
            aria-expanded={expanded}
          >
            <span>{expanded ? '收起透视' : '展开透视'}</span>
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* 4-Column Hairline Editorial Grid — Zero Box-in-Box Noise */}
      {expanded && (
        <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] md:grid-cols-2 md:divide-y-0 xl:grid-cols-4 xl:divide-x">
          {/* Column 1: What AI Is Doing & Why */}
          <div className="space-y-1.5 px-4 py-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--muted)]">
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>正在做什么 · 决策依据</span>
            </div>
            <div className="text-[12.5px] font-semibold leading-snug text-[var(--text)]">{currentAction}</div>
            <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">{rationale}</p>
            {latestTrace && (
              <div className="truncate pt-0.5 text-[10.5px] text-[var(--muted-dim)]" title={latestTrace}>
                最近动态：{latestTrace}
              </div>
            )}
          </div>

          {/* Column 2: Specialist Capabilities Invoked */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] px-4 py-3 md:border-l md:border-t-0 xl:border-l-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--muted)]">
              <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>调用的专业能力</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {capabilities.map((cap) => (
                <span
                  key={cap}
                  className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/80 px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)]"
                >
                  {cap}
                </span>
              ))}
            </div>
            {engineNote && <p className="text-[11px] leading-snug text-[var(--muted)]">{engineNote}</p>}
          </div>

          {/* Column 3: Clickable Intermediate Deliverables */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] px-4 py-3 xl:border-t-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--muted)]">
              <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>已产出成果（点选可改）</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {deliverables.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`ai-deliverable-${item.id}`}
                  onClick={item.onClick}
                  disabled={!item.onClick}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                    item.ready
                      ? 'border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-transparent text-[var(--muted)] hover:border-[var(--border)]'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${item.ready ? 'bg-emerald-500' : 'bg-[var(--muted-dim)]'}`} />
                  <span className="font-medium">{item.label}</span>
                  {item.meta && <span className="text-[10.5px] text-[var(--muted)]">{item.meta}</span>}
                </button>
              ))}
            </div>
          </div>

          {/* Column 4: QC / Rework & Upcoming Plan */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] px-4 py-3 md:border-l xl:border-l-0 xl:border-t-0">
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--muted)]">
              <span className="flex items-center gap-1.5">
                {qc.status === 'fail' ? (
                  <AlertTriangle className="h-3.5 w-3.5 text-rose-500" />
                ) : qc.status === 'pass' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                )}
                <span>质检返工 · 下一步</span>
              </span>
              {qc.onInspectQc && (
                <button
                  type="button"
                  onClick={qc.onInspectQc}
                  className="text-[10.5px] font-medium text-[var(--accent)] hover:underline"
                >
                  质检明细
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11.5px]">
              <span className="font-medium text-[var(--text)]">{qc.headline}</span>
              {qc.reworkCount && qc.reworkCount > 0 ? (
                <span className="rounded-full bg-rose-500/12 px-2 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-300">
                  返工/重试 {qc.reworkCount} 项
                </span>
              ) : null}
            </div>
            {qc.detail && <p className="line-clamp-1 text-[11px] text-[var(--muted)]">{qc.detail}</p>}

            {nextSteps.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[11px]">
                <span className="text-[10.5px] text-[var(--muted-dim)]">后续：</span>
                {nextSteps.slice(0, 3).map((ns, idx) => (
                  <React.Fragment key={ns.id}>
                    <button
                      type="button"
                      onClick={ns.onClick}
                      disabled={!ns.onClick}
                      className={`rounded-md px-1.5 py-0.5 text-[11px] transition ${
                        ns.active
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                          : 'bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {ns.label}
                    </button>
                    {idx < Math.min(nextSteps.length, 3) - 1 && (
                      <ArrowRight className="h-2.5 w-2.5 text-[var(--muted-dim)]" />
                    )}
                  </React.Fragment>
                ))}
              </div>
            )}

            {(qc.onRetryFailed || onRetry) && hasFailed && (
              <button
                type="button"
                onClick={qc.onRetryFailed || onRetry}
                className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/10 px-2.5 py-0.5 text-[10.5px] font-medium text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
              >
                <RotateCcw className="h-3 w-3" />
                <span>重修失败镜头</span>
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
