import React from 'react';
import { ArrowRight } from 'lucide-react';

export interface NextStepAction {
  id: string;
  label: string;
  hint: string;
  primary?: boolean;
  testId?: string;
  onClick: () => void;
}

export interface NextStepRailProps {
  title: string;
  subtitle?: string;
  actions: NextStepAction[];
  testId?: string;
}

/** End-of-stage continuation rail surfacing real downstream workflows without dead ends. */
export const NextStepRail: React.FC<NextStepRailProps> = ({
  title,
  subtitle,
  actions,
  testId = 'next-step-rail',
}) => {
  if (actions.length === 0) return null;

  return (
    <section
      data-testid={testId}
      aria-label={title}
      className="surface-card space-y-3.5 p-5"
    >
      <div className="min-w-0">
        <h2 className="text-[15.5px] font-semibold text-[var(--text)]">{title}</h2>
        {subtitle && (
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--muted)]">{subtitle}</p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(210px,1fr))]">
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            data-testid={action.testId}
            onClick={action.onClick}
            className={`group flex min-w-0 items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition-colors ${
              action.primary
                ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]'
                : 'border-[var(--border-subtle)] bg-[var(--surface-raised)]/65 text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]'
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium text-[var(--text)]">
                {action.label}
              </span>
              <span className="mt-0.5 block line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                {action.hint}
              </span>
            </span>
            <ArrowRight
              aria-hidden="true"
              className={`h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5 ${
                action.primary ? 'text-[var(--accent)]' : 'text-[var(--muted)] group-hover:text-[var(--text)]'
              }`}
            />
          </button>
        ))}
      </div>
    </section>
  );
};
