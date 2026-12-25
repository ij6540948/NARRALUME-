import React from 'react';
import * as Select from '@radix-ui/react-select';
import * as Slider from '@radix-ui/react-slider';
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
      className={`inline-flex h-8 cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] px-3 text-[12.5px] font-medium text-[var(--text)] outline-none transition-colors hover:border-[var(--border)] focus:border-[var(--accent)] ${className}`}
    >
      <Select.Value />
      <Select.Icon>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
      </Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content
        position="popper"
        sideOffset={6}
        className="z-[100] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] p-1.5 text-[var(--text)] shadow-[var(--shadow-elevated)]"
      >
        <Select.Viewport className="space-y-0.5">
          {options.map((opt) => (
            <Select.Item
              key={opt.value}
              value={opt.value}
              className="relative flex cursor-pointer select-none items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-[12.5px] text-[var(--text)] outline-none transition-colors data-[highlighted]:bg-[var(--accent-soft)] data-[highlighted]:text-[var(--accent)] data-[state=checked]:font-medium"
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
    className="relative h-[22px] w-[40px] shrink-0 cursor-pointer rounded-full border border-[var(--border)] bg-[var(--surface-well)] transition-colors data-[state=checked]:border-[var(--accent-strong)] data-[state=checked]:bg-[var(--accent-strong)]"
  >
    <Switch.Thumb className="block h-4 w-4 translate-x-0.5 rounded-full bg-[var(--muted)] shadow-sm transition-transform data-[state=checked]:translate-x-[19px] data-[state=checked]:bg-[var(--on-accent)]" />
  </Switch.Root>
);

export const StudioSlider: React.FC<{
  value: number;
  onValueChange: (val: number) => void;
  min: number;
  max: number;
  step?: number;
  ariaLabel: string;
  className?: string;
  testId?: string;
}> = ({ value, onValueChange, min, max, step = 1, ariaLabel, className = 'w-full', testId }) => (
  <Slider.Root
    data-testid={testId}
    min={min}
    max={max}
    step={step}
    value={[value]}
    onValueChange={([v]) => {
      if (typeof v === 'number' && Number.isFinite(v)) onValueChange(v);
    }}
    className={`relative flex h-5 touch-none select-none items-center ${className}`}
  >
    <Slider.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-[var(--border)]">
      <Slider.Range className="absolute h-full rounded-full bg-[var(--accent)]" />
    </Slider.Track>
    <Slider.Thumb
      aria-label={ariaLabel}
      className="block h-4 w-4 cursor-pointer rounded-full border-2 border-[var(--accent)] bg-[var(--surface-raised)] shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
    />
  </Slider.Root>
);
