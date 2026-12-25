import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, Keyboard, RotateCcw, Search, X } from 'lucide-react';
import { useHotkeysContext, useRecordHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  comboFromRecordedKeys,
  findShortcutConflict,
  formatShortcutForDisplay,
  SHORTCUT_ACTIONS,
  type ShortcutActionId,
} from '@/lib/shortcuts';
import { useStudioStore } from '@/store/useStudioStore';

interface PendingConflict {
  actionId: ShortcutActionId;
  conflictId: ShortcutActionId;
  combo: string;
}

export interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Configurable keyboard shortcuts dialog built on Radix Dialog + `react-hotkeys-hook`'s `useRecordHotkeys` (A01-10 / A29-10).
 */
export const ShortcutsDialog: React.FC<ShortcutsDialogProps> = ({ open, onOpenChange }) => {
  const { t } = useTranslation();
  const { shortcuts, setShortcuts, resetShortcuts } = useStudioStore();
  const { enableScope, disableScope } = useHotkeysContext();

  const [query, setQuery] = useState('');
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [conflict, setConflict] = useState<PendingConflict | null>(null);
  const [recordedKeys, { start, stop, resetKeys, isRecording }] = useRecordHotkeys(false);

  // Suspend active hotkey scopes while editing bindings so recording keys never fires shell commands.
  useEffect(() => {
    if (!open) return;
    disableScope('global');
    disableScope('workspace');
    return () => {
      stop();
      resetKeys();
      enableScope('global');
      enableScope('workspace');
    };
  }, [open, disableScope, enableScope, stop, resetKeys]);

  // Reset local dialog state when closed.
  useEffect(() => {
    if (!open) {
      setRecordingId(null);
      setConflict(null);
      setQuery('');
      stop();
      resetKeys();
    }
  }, [open, stop, resetKeys]);

  // Capture completed chord as soon as a non-modifier key is recorded.
  useEffect(() => {
    if (!recordingId || !isRecording || recordedKeys.size === 0) return;

    if (recordedKeys.size === 1 && recordedKeys.has('escape')) {
      stop();
      resetKeys();
      setRecordingId(null);
      return;
    }

    const combo = comboFromRecordedKeys(recordedKeys);
    if (!combo) return;

    stop();
    resetKeys();
    const conflictId = findShortcutConflict(shortcuts, recordingId, combo);
    if (conflictId) {
      setConflict({ actionId: recordingId, conflictId, combo });
      setRecordingId(null);
      return;
    }

    setShortcuts({ ...shortcuts, [recordingId]: combo });
    setConflict(null);
    setRecordingId(null);
  }, [recordingId, isRecording, recordedKeys, shortcuts, setShortcuts, stop, resetKeys]);

  const filteredActions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SHORTCUT_ACTIONS;
    return SHORTCUT_ACTIONS.filter((meta) => {
      const name = t(`shortcuts.actions.${meta.id}.name`).toLowerCase();
      const desc = t(`shortcuts.actions.${meta.id}.desc`).toLowerCase();
      const key = formatShortcutForDisplay(shortcuts[meta.id] ?? '').toLowerCase();
      return name.includes(q) || desc.includes(q) || meta.id.toLowerCase().includes(q) || key.includes(q);
    });
  }, [query, shortcuts, t]);

  const beginRecording = (id: ShortcutActionId) => {
    setConflict(null);
    setRecordingId(id);
    resetKeys();
    start();
  };

  const applyForceReplace = () => {
    if (!conflict) return;
    setShortcuts({
      ...shortcuts,
      [conflict.conflictId]: '',
      [conflict.actionId]: conflict.combo,
    });
    setConflict(null);
  };

  const handleResetAll = () => {
    stop();
    resetKeys();
    setRecordingId(null);
    setConflict(null);
    resetShortcuts();
    toast(t('shortcuts.resetDone'));
  };

  const recordingPreview =
    recordedKeys.size > 0 ? Array.from(recordedKeys).map((k) => k.toUpperCase()).join('+') : t('shortcuts.pressKeys');

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[95] bg-black/55" />
        <Dialog.Content
          data-testid="shortcuts-dialog"
          className="fixed left-1/2 top-1/2 z-[96] flex max-h-[82vh] w-[min(640px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl"
        >
          <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-5 py-4">
            <div className="min-w-0">
              <Dialog.Title className="flex items-center gap-2 text-[16px] font-semibold">
                <Keyboard className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                <span>{t('shortcuts.title')}</span>
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-[13px] text-[var(--muted)]">
                {t('shortcuts.description')}
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label={t('common.close')}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
            >
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>

          <div className="border-b border-[var(--border-subtle)] px-5 py-3">
            <div className="flex items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />
              <input
                type="search"
                data-testid="shortcuts-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('shortcuts.searchPlaceholder')}
                className="w-full bg-transparent text-[13.5px] text-[var(--text)] !outline-none placeholder:text-[var(--muted-dim)]"
              />
            </div>

            {conflict && (
              <div
                role="alert"
                data-testid="shortcut-conflict"
                className="mt-3 flex flex-col gap-2.5 rounded-xl border border-[var(--error)] bg-[var(--surface-raised)] p-3 text-[13px]"
              >
                <div className="flex items-start gap-2 text-[var(--error)]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">
                      {t('shortcuts.conflictTitle')} ({formatShortcutForDisplay(conflict.combo)})
                    </div>
                    <p className="mt-0.5 text-[var(--text)]">
                      {t('shortcuts.conflictMessage', {
                        name: t(`shortcuts.actions.${conflict.conflictId}.name`),
                      })}
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    data-testid="shortcut-conflict-cancel"
                    onClick={() => setConflict(null)}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] text-[var(--text)] hover:bg-[var(--surface-hover)]"
                  >
                    {t('shortcuts.cancel')}
                  </button>
                  <button
                    type="button"
                    data-testid="shortcut-conflict-replace"
                    onClick={applyForceReplace}
                    className="rounded-lg border border-[var(--error)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--error)] hover:bg-[var(--surface-hover)]"
                  >
                    {t('shortcuts.forceReplace')}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto px-5 py-3">
            {filteredActions.length === 0 ? (
              <p className="py-10 text-center text-[13.5px] text-[var(--muted)]">{t('shortcuts.empty')}</p>
            ) : (
              filteredActions.map((meta) => {
                const isRowRecording = recordingId === meta.id;
                const current = shortcuts[meta.id] ?? '';
                const formatted = formatShortcutForDisplay(current);
                return (
                  <div
                    key={meta.id}
                    data-testid={`shortcut-row-${meta.id}`}
                    className={`flex items-center justify-between gap-4 rounded-xl border px-3.5 py-2.5 ${
                      isRowRecording
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-medium text-[var(--text)]">
                          {t(`shortcuts.actions.${meta.id}.name`)}
                        </span>
                        <span className="rounded-md bg-[var(--surface-raised)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                          {meta.scope === 'global' ? t('shortcuts.scopeGlobal') : t('shortcuts.scopeWorkspace')}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-[12.5px] text-[var(--muted)]">
                        {t(`shortcuts.actions.${meta.id}.desc`)}
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid={`shortcut-bind-${meta.id}`}
                      onClick={() => (isRowRecording ? (stop(), resetKeys(), setRecordingId(null)) : beginRecording(meta.id))}
                      aria-label={`${t(`shortcuts.actions.${meta.id}.name`)}: ${formatted || t('shortcuts.unassigned')}`}
                      className={`shrink-0 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium ${
                        isRowRecording
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text)] hover:border-[var(--accent)]'
                      }`}
                    >
                      {isRowRecording ? recordingPreview : formatted || t('shortcuts.unassigned')}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-5 py-3.5">
            <button
              type="button"
              data-testid="shortcuts-reset"
              onClick={handleResetAll}
              className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('shortcuts.resetDefault')}</span>
            </button>
            <Dialog.Close className="btn-iris rounded-full px-4 py-1.5 text-[13px] font-medium">
              {t('common.close')}
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
