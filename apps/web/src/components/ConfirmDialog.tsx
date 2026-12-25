import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as AlertDialog from '@radix-ui/react-alert-dialog';

export interface ConfirmOptions {
  title?: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface ConfirmDialogProps extends ConfirmOptions {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onCancel?: () => void;
}

/** 基于 @radix-ui/react-alert-dialog 的非阻塞确认弹窗，支持 Esc/Enter 键盘操作与 WCAG AA 焦点管理。 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  onOpenChange,
  title = '请确认操作',
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = true,
  onConfirm,
  onCancel,
}) => (
  <AlertDialog.Root
    open={open}
    onOpenChange={(next) => {
      if (!next) onCancel?.();
      onOpenChange(next);
    }}
  >
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-[1px]" />
      <AlertDialog.Content
        data-testid="confirm-dialog"
        className="fixed left-1/2 top-1/2 z-[121] w-[min(420px,92vw)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-5 text-[var(--text)] shadow-2xl focus:outline-none"
      >
        <div className="space-y-2">
          <AlertDialog.Title className="text-[15.5px] font-semibold leading-snug text-[var(--text)]">
            {title}
          </AlertDialog.Title>
          <AlertDialog.Description className="text-[13.5px] leading-relaxed text-[var(--muted)]">
            {description}
          </AlertDialog.Description>
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          <AlertDialog.Cancel asChild>
            <button
              type="button"
              data-testid="confirm-cancel"
              onClick={onCancel}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              {cancelLabel}
            </button>
          </AlertDialog.Cancel>
          <AlertDialog.Action asChild>
            <button
              type="button"
              data-testid="confirm-ok"
              onClick={onConfirm}
              className={`rounded-full px-4 py-1.5 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                danger ? 'bg-[var(--error)] text-[var(--on-accent)] hover:opacity-90' : 'btn-iris'
              }`}
            >
              {confirmLabel}
            </button>
          </AlertDialog.Action>
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>
);

/** 命令式异步确认 Hook：替代浏览器阻塞弹窗，返回 { confirm, dialog }。 */
export function useConfirm(): {
  confirm: (input: string | ConfirmOptions) => Promise<boolean>;
  dialog: React.ReactNode;
} {
  const [state, setState] = useState<(ConfirmOptions & { open: boolean }) | null>(null);
  const resolverRef = useRef<((ok: boolean) => void) | null>(null);

  const settle = useCallback((ok: boolean) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setState(null);
    resolve?.(ok);
  }, []);

  useEffect(() => () => {
    resolverRef.current?.(false);
    resolverRef.current = null;
  }, []);

  const confirm = useCallback((input: string | ConfirmOptions): Promise<boolean> => {
    if (resolverRef.current) {
      resolverRef.current(false);
      resolverRef.current = null;
    }
    const opts: ConfirmOptions = typeof input === 'string' ? { description: input } : input;
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setState({ ...opts, open: true });
    });
  }, []);

  const dialog = state ? (
    <ConfirmDialog
      open={state.open}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
      title={state.title}
      description={state.description}
      confirmLabel={state.confirmLabel}
      cancelLabel={state.cancelLabel}
      danger={state.danger}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  ) : null;

  return { confirm, dialog };
}
