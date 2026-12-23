import React from 'react';
import * as Context from '@radix-ui/react-context-menu';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { MoreHorizontal, type LucideIcon } from 'lucide-react';

export interface Action {
  label: string;
  icon: LucideIcon;
  run?: () => void;
  /** 点开还有下一层可以选 */
  more?: Array<{ label: string; run: () => void }>;
  danger?: boolean;
  off?: boolean;
}

const BOX = 'z-[70] max-h-[60vh] min-w-[190px] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-1.5 text-[var(--text)] shadow-2xl';
const LINE = 'flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-[13.5px] outline-none data-[highlighted]:bg-[var(--accent-soft)] data-[disabled]:cursor-default data-[disabled]:opacity-45';

const Lines: React.FC<{ kit: typeof Context | typeof Dropdown; actions: Action[] }> = ({ kit, actions }) => {
  const K = kit as typeof Dropdown;
  return actions.map(({ label, icon: Icon, run, more, danger, off }) =>
    more ? (
      <K.Sub key={label}>
        <K.SubTrigger disabled={off} className={LINE}>
          <Icon className="h-4 w-4 text-[var(--muted)]" />
          {label}
        </K.SubTrigger>
        <K.Portal>
          <K.SubContent sideOffset={6} className={BOX}>
            {more.map((m) => (
              <K.Item key={m.label} onSelect={m.run} className={LINE}>
                {m.label}
              </K.Item>
            ))}
          </K.SubContent>
        </K.Portal>
      </K.Sub>
    ) : (
      <K.Item key={label} disabled={off} onSelect={run} className={`${LINE} ${danger ? 'text-[var(--danger)]' : ''}`}>
        <Icon className={`h-4 w-4 ${danger ? '' : 'text-[var(--muted)]'}`} />
        {label}
      </K.Item>
    ),
  );
};

/** 右键菜单：把常用操作放在东西本身上。 */
export const RightClick: React.FC<{ actions: Action[]; children: React.ReactElement }> = ({ actions, children }) => (
  <Context.Root>
    <Context.Trigger asChild>{children}</Context.Trigger>
    <Context.Portal>
      <Context.Content onCloseAutoFocus={(e) => e.preventDefault()} className={BOX}>
        <Lines kit={Context} actions={actions} />
      </Context.Content>
    </Context.Portal>
  </Context.Root>
);

/** 三个点按钮：和右键是同一份操作，不会用右键的人也找得到。 */
export const MoreButton: React.FC<{ actions: Action[]; label: string; className?: string }> = ({ actions, label, className = '' }) => (
  <Dropdown.Root>
    <Dropdown.Trigger aria-label={label} onClick={(e) => e.stopPropagation()} className={`flex h-8 w-8 items-center justify-center rounded-full ${className}`}>
      <MoreHorizontal className="h-4 w-4" />
    </Dropdown.Trigger>
    <Dropdown.Portal>
      <Dropdown.Content align="end" sideOffset={6} onCloseAutoFocus={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()} className={BOX}>
        <Lines kit={Dropdown} actions={actions} />
      </Dropdown.Content>
    </Dropdown.Portal>
  </Dropdown.Root>
);
