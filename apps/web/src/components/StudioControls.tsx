import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Popover from '@radix-ui/react-popover';
import * as Select from '@radix-ui/react-select';
import * as Slider from '@radix-ui/react-slider';
import * as Switch from '@radix-ui/react-switch';
import * as Tooltip from '@radix-ui/react-tooltip';
import { clsx, type ClassValue } from 'clsx';
import { Check, ChevronDown, X } from 'lucide-react';
import { twMerge } from 'tailwind-merge';

export type { ClassValue };

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export interface SelectOption {
  value: string;
  label: string;
}

export const StudioSelect: React.FC<{
  value: string;
  onValueChange: (val: string) => void;
  options: SelectOption[];
  ariaLabel?: string;
  className?: string;
  testId?: string;
}> = ({ value, onValueChange, options, ariaLabel, className = 'min-w-[116px]', testId }) => (
  <Select.Root value={value} onValueChange={onValueChange}>
    <Select.Trigger
      data-testid={testId}
      aria-label={ariaLabel}
      className={cn(
        'inline-flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text)] outline-none transition-colors hover:border-[var(--accent)] focus:border-[var(--accent)]',
        className,
      )}
    >
      <Select.Value />
      <Select.Icon>
        <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)]" />
      </Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content
        position="popper"
        sideOffset={6}
        className="z-[120] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--text)] shadow-2xl"
      >
        <Select.Viewport>
          {options.map((opt) => (
            <Select.Item
              key={opt.value}
              value={opt.value}
              className="relative flex cursor-pointer select-none items-center justify-between gap-3 rounded-lg px-3 py-2 text-[12.5px] text-[var(--text)] outline-none data-[highlighted]:bg-[var(--accent-soft)] data-[highlighted]:text-[var(--accent)]"
            >
              <Select.ItemText>{opt.label}</Select.ItemText>
              <Select.ItemIndicator>
                <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
              </Select.ItemIndicator>
            </Select.Item>
          ))}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
);

export const StudioSwitch: React.FC<{
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  ariaLabel?: string;
  testId?: string;
  disabled?: boolean;
  className?: string;
}> = ({ checked, onCheckedChange, ariaLabel, testId, disabled, className }) => (
  <Switch.Root
    data-testid={testId}
    aria-label={ariaLabel}
    checked={checked}
    disabled={disabled}
    onCheckedChange={onCheckedChange}
    className={cn(
      'relative h-[22px] w-[40px] shrink-0 cursor-pointer rounded-full border border-[var(--border)] bg-[var(--surface-raised)] transition-colors data-[state=checked]:border-[var(--accent)] data-[state=checked]:bg-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50',
      className,
    )}
  >
    <Switch.Thumb className="block h-4 w-4 translate-x-0.5 rounded-full bg-[var(--muted)] shadow-sm transition-transform data-[state=checked]:translate-x-[19px] data-[state=checked]:bg-[var(--on-accent)]" />
  </Switch.Root>
);

export interface StudioSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  onValueChange: (val: number) => void;
  onValueCommit?: (val: number) => void;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
  testId?: string;
}

export const StudioSlider: React.FC<StudioSliderProps> = ({
  value,
  min,
  max,
  step = 1,
  defaultValue,
  onValueChange,
  onValueCommit,
  ariaLabel,
  className,
  disabled = false,
  testId,
}) => {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const safeMax = Number.isFinite(max) && max > min ? max : min + safeStep;
  const safeVal = Number.isFinite(value) ? Math.min(safeMax, Math.max(min, value)) : min;
  const handleReset = () => {
    if (disabled || defaultValue === undefined) return;
    const clamped = Math.min(safeMax, Math.max(min, defaultValue));
    onValueChange(clamped);
    onValueCommit?.(clamped);
  };

  return (
    <Slider.Root
      data-testid={testId}
      value={[safeVal]}
      min={min}
      max={safeMax}
      step={safeStep}
      disabled={disabled}
      onValueChange={(vals) => {
        if (typeof vals[0] === 'number') onValueChange(vals[0]);
      }}
      onValueCommit={(vals) => {
        if (typeof vals[0] === 'number') onValueCommit?.(vals[0]);
      }}
      onDoubleClick={handleReset}
      title={defaultValue !== undefined ? `双击复位至默认值 (${defaultValue})` : undefined}
      className={cn(
        'relative flex h-5 w-full touch-none select-none items-center',
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        className,
      )}
    >
      <Slider.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)]">
        <Slider.Range className="absolute h-full bg-[var(--accent)]" />
      </Slider.Track>
      <Slider.Thumb
        aria-label={ariaLabel}
        className="block h-3.5 w-3.5 rounded-full border border-[var(--accent)] bg-[var(--surface)] shadow-sm transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-1"
      />
    </Slider.Root>
  );
};

export interface StudioDropdownMenuItem {
  id: string;
  label: string;
  desc?: string;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface StudioDropdownMenuProps {
  trigger: React.ReactNode;
  items: StudioDropdownMenuItem[];
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  sideOffset?: number;
  contentClassName?: string;
  testId?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export const StudioDropdownMenu: React.FC<StudioDropdownMenuProps> = ({
  trigger,
  items,
  align = 'end',
  side = 'bottom',
  sideOffset = 6,
  contentClassName,
  testId,
  open,
  onOpenChange,
}) => (
  <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
    {React.isValidElement(trigger) ? (
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
    ) : (
      <DropdownMenu.Trigger type="button">{trigger}</DropdownMenu.Trigger>
    )}
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        data-testid={testId}
        align={align}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(
          'z-[120] min-w-[216px] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text)] shadow-2xl outline-none',
          contentClassName,
        )}
      >
        {items.map((item, idx) => (
          <React.Fragment key={item.id}>
            {item.separatorBefore && idx > 0 && (
              <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
            )}
            <DropdownMenu.Item
              disabled={item.disabled}
              onSelect={() => {
                if (!item.disabled) item.onSelect();
              }}
              className={cn(
                'flex w-full cursor-pointer select-none items-start gap-2 rounded-lg px-2.5 py-2 text-left outline-none transition-colors',
                item.danger
                  ? 'text-[var(--error)] data-[highlighted]:bg-[var(--error)]/10 data-[highlighted]:text-[var(--error)]'
                  : 'text-[var(--text)] data-[highlighted]:bg-[var(--surface-raised)] data-[highlighted]:text-[var(--text)]',
                item.disabled && 'pointer-events-none opacity-45',
              )}
            >
              {item.icon && (
                <span
                  className={cn(
                    'mt-0.5 shrink-0',
                    item.danger ? 'text-[var(--error)]' : 'text-[var(--text)]',
                  )}
                >
                  {item.icon}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2 text-[12px] font-medium">
                  <span className="truncate">{item.label}</span>
                  {item.badge}
                </span>
                {item.desc && (
                  <span className="mt-0.5 block text-[11px] leading-snug text-[var(--muted)]">
                    {item.desc}
                  </span>
                )}
              </span>
            </DropdownMenu.Item>
          </React.Fragment>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
);

export interface StudioPopoverProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  sideOffset?: number;
  contentClassName?: string;
  testId?: string;
  modal?: boolean;
}

export const StudioPopover: React.FC<StudioPopoverProps> = ({
  open,
  onOpenChange,
  trigger,
  children,
  align = 'end',
  side = 'bottom',
  sideOffset = 8,
  contentClassName,
  testId,
  modal = false,
}) => (
  <Popover.Root open={open} onOpenChange={onOpenChange} modal={modal}>
    {React.isValidElement(trigger) ? (
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
    ) : (
      <Popover.Trigger type="button">{trigger}</Popover.Trigger>
    )}
    <Popover.Portal>
      <Popover.Content
        data-testid={testId}
        align={align}
        side={side}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(
          'z-[120] max-w-[calc(100vw-24px)] rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[var(--text)] shadow-2xl outline-none',
          contentClassName,
        )}
      >
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
);

export interface StudioTooltipProps {
  content: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  delayDuration?: number;
  disabled?: boolean;
  contentClassName?: string;
}

export const StudioTooltip: React.FC<StudioTooltipProps> = ({
  content,
  children,
  side = 'top',
  align = 'center',
  sideOffset = 6,
  delayDuration = 280,
  disabled = false,
  contentClassName,
}) => {
  if (disabled || !content) return <>{children}</>;

  return (
    <Tooltip.Provider delayDuration={delayDuration} skipDelayDuration={120}>
      <Tooltip.Root>
        {React.isValidElement(children) ? (
          <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        ) : (
          <Tooltip.Trigger asChild>
            <span>{children}</span>
          </Tooltip.Trigger>
        )}
        <Tooltip.Portal>
          <Tooltip.Content
            side={side}
            align={align}
            sideOffset={sideOffset}
            collisionPadding={10}
            className={cn(
              'z-[130] max-w-[280px] select-none rounded-lg border border-[var(--border)] bg-[var(--text)] px-2.5 py-1.5 text-[11px] font-medium leading-snug text-[var(--bg)] shadow-lg',
              contentClassName,
            )}
          >
            {content}
            <Tooltip.Arrow className="fill-[var(--text)]" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
};

export interface StudioConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  testId?: string;
}

export const StudioConfirmDialog: React.FC<StudioConfirmDialogProps> = ({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  busy = false,
  onConfirm,
  testId,
}) => {
  const [submitting, setSubmitting] = useState(false);
  const isBusy = busy || submitting;

  const handleConfirm = async () => {
    if (isBusy) return;
    setSubmitting(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(v) => !isBusy && onOpenChange(v)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[140] bg-black/60 backdrop-blur-xs" />
        <Dialog.Content
          data-testid={testId}
          aria-describedby={description ? undefined : undefined}
          className="fixed left-1/2 top-1/2 z-[140] w-[92vw] max-w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] shadow-2xl outline-none"
        >
          <div className="flex items-start justify-between gap-3">
            <Dialog.Title className="text-[15px] font-semibold leading-snug text-[var(--text)]">
              {title}
            </Dialog.Title>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onOpenChange(false)}
              aria-label="关闭确认弹窗"
              className="rounded-md p-0.5 text-[var(--muted)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {description && (
            <Dialog.Description asChild={typeof description !== 'string'}>
              {typeof description === 'string' ? (
                <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--muted)]">{description}</p>
              ) : (
                <div className="mt-2 text-[12.5px] leading-relaxed text-[var(--muted)]">{description}</div>
              )}
            </Dialog.Description>
          )}
          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onOpenChange(false)}
              className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-45"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleConfirm()}
              className={cn(
                'rounded-full px-4 py-1.5 text-[12.5px] font-medium transition-all disabled:opacity-50',
                danger ? 'bg-[var(--error)] text-white hover:opacity-90' : 'btn-iris',
              )}
            >
              {isBusy ? '处理中…' : confirmLabel}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
