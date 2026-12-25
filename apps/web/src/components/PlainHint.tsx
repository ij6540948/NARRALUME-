import React from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { HelpCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export interface PlainHintProps {
  /** Plain-language explanation of why this default is chosen or what changing it does. */
  why?: string;
  /** Shows a subtle "Recommended" badge when true. */
  recommended?: boolean;
  /** Accessible label for the tooltip trigger button. */
  label?: string;
  /** When true, also displays the plain explanation inline next to the control. */
  inline?: boolean;
  className?: string;
}

/**
 * Novice-friendly plain-language hint and recommendation indicator built on Radix Tooltip (提12).
 */
export const PlainHint: React.FC<PlainHintProps> = ({
  why,
  recommended = false,
  label,
  inline = false,
  className = '',
}) => {
  const { t } = useTranslation();

  if (!why && !recommended) return null;

  return (
    <span className={`inline-flex flex-wrap items-center gap-1.5 align-middle ${className}`.trim()}>
      {recommended && (
        <span
          data-testid="plain-hint-recommended"
          className="inline-flex items-center rounded-md border border-[var(--accent)]/45 bg-[var(--surface-raised)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text)]"
        >
          {t('plainHint.recommended')}
        </span>
      )}
      {why && inline && <span className="text-[12.5px] text-[var(--muted)]">{why}</span>}
      {why && !inline && (
        <Tooltip.Provider delayDuration={180}>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                aria-label={label || t('plainHint.whyDefault')}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
              >
                <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content
                sideOffset={6}
                className="z-[95] max-w-[280px] rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--text)] shadow-xl"
              >
                {why}
                <Tooltip.Arrow className="fill-[var(--border)]" />
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        </Tooltip.Provider>
      )}
    </span>
  );
};
