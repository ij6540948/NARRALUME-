import React, { useMemo } from 'react';
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  useGroupRef,
  usePanelRef,
  type GroupImperativeHandle,
  type GroupProps,
  type LayoutStorage,
  type PanelImperativeHandle,
  type PanelProps,
  type SeparatorProps,
} from 'react-resizable-panels';

import { useStudioStore } from '@/store/useStudioStore';

export { useGroupRef, usePanelRef };
export type { GroupImperativeHandle, PanelImperativeHandle };

function createSafeStorage(): LayoutStorage | undefined {
  if (typeof window === 'undefined') return undefined;
  return {
    getItem: (key) => {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // Ignore storage quota errors in restricted browsing contexts.
      }
    },
  };
}

interface PersistedGroupInnerProps extends Omit<GroupProps, 'defaultLayout' | 'onLayoutChanged'> {
  storageId: string;
  onLayoutChanged?: GroupProps['onLayoutChanged'];
}

const PersistedGroupInner: React.FC<PersistedGroupInnerProps> = ({
  storageId,
  onLayoutChanged,
  children,
  ...rest
}) => {
  const storage = useMemo(() => createSafeStorage(), []);
  const { defaultLayout, onLayoutChanged: saveLayout } = useDefaultLayout({
    id: `narralume-layout:${storageId}`,
    storage,
    onlySaveAfterUserInteractions: true,
  });

  return (
    <Group
      {...rest}
      defaultLayout={defaultLayout}
      onLayoutChanged={(layout, meta) => {
        saveLayout(layout, meta);
        onLayoutChanged?.(layout, meta);
      }}
    >
      {children}
    </Group>
  );
};

export interface ResizableGroupProps extends GroupProps {
  /** Persistence key; cleared automatically when `triggerResetLayout()` runs. */
  storageId?: string;
}

/** Thin wrapper around `react-resizable-panels` v4 `Group` with layout-reset support (A01-12). */
export const ResizableGroup: React.FC<ResizableGroupProps> = ({
  storageId,
  className = '',
  children,
  ...rest
}) => {
  const resetLayoutVersion = useStudioStore((s) => s.resetLayoutVersion);
  const mergedClass = `min-h-0 min-w-0 ${className}`.trim();

  if (storageId) {
    return (
      <PersistedGroupInner
        key={`${storageId}:${resetLayoutVersion}`}
        storageId={storageId}
        className={mergedClass}
        {...rest}
      >
        {children}
      </PersistedGroupInner>
    );
  }

  return (
    <Group key={`group:${resetLayoutVersion}`} className={mergedClass} {...rest}>
      {children}
    </Group>
  );
};

export type ResizablePanelProps = PanelProps;

/** Thin wrapper around `react-resizable-panels` v4 `Panel`. Note: numeric sizes are pixels, `%` strings are percentages. */
export const ResizablePanel: React.FC<ResizablePanelProps> = ({ className = '', ...rest }) => (
  <Panel className={`min-h-0 min-w-0 ${className}`.trim()} {...rest} />
);

export interface ResizableHandleProps extends SeparatorProps {
  /** Axis of the parent Group (`horizontal` renders a vertical divider; `vertical` renders a horizontal divider). */
  orientation?: 'horizontal' | 'vertical';
  label?: string;
}

/** Keyboard-accessible drag handle powered by `react-resizable-panels` v4 `Separator`. */
export const ResizableHandle: React.FC<ResizableHandleProps> = ({
  orientation = 'horizontal',
  label,
  className = '',
  ...rest
}) => {
  const axisClass =
    orientation === 'vertical'
      ? 'h-1.5 w-full cursor-row-resize'
      : 'w-1.5 h-full cursor-col-resize';
  return (
    <Separator
      aria-label={label ?? (orientation === 'vertical' ? 'Resize vertical panels' : 'Resize horizontal panels')}
      className={`group flex shrink-0 items-center justify-center bg-transparent focus-visible:outline-none ${axisClass} ${className}`.trim()}
      {...rest}
    >
      <span
        aria-hidden="true"
        className={`rounded-full bg-[var(--border-subtle)] group-hover:bg-[var(--accent)] group-focus-visible:bg-[var(--accent)] ${
          orientation === 'vertical' ? 'h-0.5 w-10' : 'h-10 w-0.5'
        }`}
      />
    </Separator>
  );
};
