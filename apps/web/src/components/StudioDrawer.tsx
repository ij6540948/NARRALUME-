import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export interface StudioDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: string;
  widthClass?: string;
  testId?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/** Thin right-hand slide-over inspector drawer powered by @radix-ui/react-dialog. */
export const StudioDrawer: React.FC<StudioDrawerProps> = ({
  open,
  onOpenChange,
  title,
  description,
  widthClass = 'w-[min(420px,92vw)]',
  testId,
  footer,
  children,
}) => {
  const { t } = useTranslation();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px]" />
        <Dialog.Content
          data-testid={testId}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={`animate-drawer-in fixed inset-y-0 right-0 z-[76] flex max-w-full flex-col border-l border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)] outline-none ${widthClass}`}
        >
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]">{title}</Dialog.Title>
              {description && <Dialog.Description className="mt-1 text-[12.5px] leading-relaxed text-[var(--muted)]">{description}</Dialog.Description>}
            </div>
            <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
          {footer && <footer className="shrink-0 border-t border-[var(--border-subtle)] px-5 py-3.5">{footer}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
