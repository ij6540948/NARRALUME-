import React from 'react';
import { ChevronRight } from 'lucide-react';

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
      className="space-y-3.5 border-t border-[var(--border-subtle)] pt-6"
    >
      <div className="min-w-0">
        <h2 className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">{title}</h2>
        {subtitle && (
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--muted)]">{subtitle}</p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(220px,1fr))]">
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            data-testid={action.testId}
            onClick={action.onClick}
            className={`group flex min-w-0 cursor-pointer items-center justify-between gap-3 rounded-xl px-4 py-3 text-left transition-colors ${
              action.primary
                ? 'bg-[var(--accent-soft)] text-[var(--text)] hover:bg-[var(--surface-raised)]'
                : 'bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-raised)]'
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium text-[var(--text)]">
                {action.label}
              </span>
              <span className={`mt-0.5 block line-clamp-2 text-[12px] leading-relaxed ${action.primary ? 'text-[var(--text)]/75' : 'text-[var(--muted)]'}`}>
                {action.hint}
              </span>
            </span>
            <ChevronRight
              aria-hidden="true"
              className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5 ${
                action.primary ? 'text-[var(--accent)]' : 'text-[var(--muted)] group-hover:text-[var(--text)]'
              }`}
            />
          </button>
        ))}
      </div>
    </section>
  );
};
