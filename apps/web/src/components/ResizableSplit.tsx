import React, { useCallback, useEffect, useRef, useState } from 'react';

interface ResizableSplitProps {
  storageKey: string;
  defaultLeftPx: number;
  minLeftPx?: number;
  maxLeftPx?: number;
  left: React.ReactNode;
  right: React.ReactNode;
  className?: string;
}

/**
 * Draggable custom workspace split panel persisting user layout to localStorage (A01-12).
 */
export const ResizableSplit: React.FC<ResizableSplitProps> = ({
  storageKey,
  defaultLeftPx,
  minLeftPx = 220,
  maxLeftPx = 560,
  left,
  right,
  className = '',
}) => {
  const [leftPx, setLeftPx] = useState<number>(() => {
    if (typeof window === 'undefined') return defaultLeftPx;
    const saved = Number(window.localStorage.getItem(storageKey));
    return Number.isFinite(saved) && saved >= minLeftPx && saved <= maxLeftPx ? saved : defaultLeftPx;
  });
  const dragging = useRef(false);
  const startX = useRef(0);
  const startW = useRef(leftPx);

  const onMouseMove = useCallback(
    (e: MouseEvent) => {
      if (!dragging.current) return;
      const next = Math.max(minLeftPx, Math.min(maxLeftPx, startW.current + (e.clientX - startX.current)));
      setLeftPx(next);
      try {
        window.localStorage.setItem(storageKey, String(Math.round(next)));
      } catch {
        // ignore
      }
    },
    [minLeftPx, maxLeftPx, storageKey],
  );

  const onMouseUp = useCallback(() => {
    dragging.current = false;
    document.body.style.cursor = '';
  }, []);

  useEffect(() => {
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [onMouseMove, onMouseUp]);

  return (
    <div className={`flex min-h-0 flex-1 overflow-hidden ${className}`}>
      <div style={{ width: `${leftPx}px` }} className="flex min-h-0 shrink-0 flex-col overflow-hidden">
        {left}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整分栏宽度（双击重置）"
        title="拖拽调整分栏宽度，双击重置默认布局"
        onMouseDown={(e) => {
          dragging.current = true;
          startX.current = e.clientX;
          startW.current = leftPx;
          document.body.style.cursor = 'col-resize';
        }}
        onDoubleClick={() => {
          setLeftPx(defaultLeftPx);
          window.localStorage.removeItem(storageKey);
        }}
        className="w-1.5 shrink-0 cursor-col-resize bg-[var(--border-subtle)] transition-colors hover:bg-[var(--accent)]"
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{right}</div>
    </div>
  );
};
