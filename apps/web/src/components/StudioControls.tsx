import React from 'react';
import * as Select from '@radix-ui/react-select';
import * as Switch from '@radix-ui/react-switch';
import { Check, ChevronDown } from 'lucide-react';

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
      className={`inline-flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text)] outline-none transition-colors hover:border-[var(--accent)] focus:border-[var(--accent)] ${className}`}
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
        className="z-[100] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--text)] shadow-2xl"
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
}> = ({ checked, onCheckedChange, ariaLabel, testId }) => (
  <Switch.Root
    data-testid={testId}
    aria-label={ariaLabel}
    checked={checked}
    onCheckedChange={onCheckedChange}
    className="relative h-[22px] w-[40px] shrink-0 cursor-pointer rounded-full border border-[var(--border)] bg-[var(--surface-raised)] transition-colors data-[state=checked]:border-[var(--accent)] data-[state=checked]:bg-[var(--accent)]"
  >
    <Switch.Thumb className="block h-4 w-4 translate-x-0.5 rounded-full bg-[var(--muted)] shadow-sm transition-transform data-[state=checked]:translate-x-[19px] data-[state=checked]:bg-[var(--on-accent)]" />
  </Switch.Root>
);
