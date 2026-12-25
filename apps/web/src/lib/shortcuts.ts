/**
 * Unified keyboard shortcut registry, normalization, persistence, and conflict detection (A01-10).
 * Runtime execution is powered by `react-hotkeys-hook` in the main shell and OpenReel `keyboardShortcuts` in the editor iframe.
 */

export const SHORTCUTS_STORAGE_KEY = 'narralume-shortcuts';

export type ShortcutScope = 'global' | 'workspace';
export type ShortcutCategory = 'playback' | 'editing' | 'timeline' | 'project' | 'global';

export type ShortcutActionId =
  | 'playback.toggle'
  | 'edit.undo'
  | 'edit.redo'
  | 'timeline.split'
  | 'project.save'
  | 'global.search'
  | 'global.help'
  | 'preview.window';

export type ShortcutMap = Record<ShortcutActionId, string>;

export interface ShortcutMeta {
  id: ShortcutActionId;
  scope: ShortcutScope;
  category: ShortcutCategory;
  defaultKey: string;
  /** Corresponding action ID in OpenReel's keyboardShortcuts service when synced to the editor iframe. */
  openreelId?: string;
}

export const SHORTCUT_ACTIONS: readonly ShortcutMeta[] = [
  { id: 'playback.toggle', scope: 'workspace', category: 'playback', defaultKey: 'space', openreelId: 'playback.playPause' },
  { id: 'edit.undo', scope: 'workspace', category: 'editing', defaultKey: 'mod+z', openreelId: 'editing.undo' },
  { id: 'edit.redo', scope: 'workspace', category: 'editing', defaultKey: 'mod+shift+z', openreelId: 'editing.redo' },
  { id: 'timeline.split', scope: 'workspace', category: 'timeline', defaultKey: 's', openreelId: 'editing.split' },
  { id: 'project.save', scope: 'workspace', category: 'project', defaultKey: 'mod+s', openreelId: 'file.save' },
  { id: 'global.search', scope: 'global', category: 'global', defaultKey: 'mod+k' },
  { id: 'global.help', scope: 'global', category: 'global', defaultKey: 'shift+?' },
  { id: 'preview.window', scope: 'workspace', category: 'project', defaultKey: 'mod+shift+p' },
] as const;

export const DEFAULT_SHORTCUTS: ShortcutMap = SHORTCUT_ACTIONS.reduce(
  (acc, item) => {
    acc[item.id] = item.defaultKey;
    return acc;
  },
  {} as ShortcutMap,
);

const MODIFIER_ALIASES: Record<string, 'mod' | 'shift' | 'alt'> = {
  mod: 'mod',
  ctrl: 'mod',
  control: 'mod',
  cmd: 'mod',
  command: 'mod',
  meta: 'mod',
  os: 'mod',
  shift: 'shift',
  alt: 'alt',
  option: 'alt',
};

const KEY_ALIASES: Record<string, string> = {
  ' ': 'space',
  spacebar: 'space',
  space: 'space',
  esc: 'escape',
  escape: 'escape',
  return: 'enter',
  slash: '/',
  '/': '/',
  '?': '?',
  backquote: '`',
  minus: '-',
  equal: '=',
  bracketleft: '[',
  bracketright: ']',
  comma: ',',
  period: '.',
  semicolon: ';',
  quote: "'",
  backslash: '\\',
};

const MODIFIER_KEYS = new Set(Object.keys(MODIFIER_ALIASES));

/** Normalize any user/config key chord into canonical form: `mod+shift+alt+<key>`. */
export function normalizeShortcutCombo(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const trailingPlus = trimmed.endsWith('+') && trimmed.length > 1;
  const parts = (trailingPlus ? trimmed.slice(0, -1) : trimmed)
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (trailingPlus) parts.push('+');

  let hasMod = false;
  let hasShift = false;
  let hasAlt = false;
  let mainKey = '';

  for (const part of parts) {
    const mod = MODIFIER_ALIASES[part];
    if (mod === 'mod') hasMod = true;
    else if (mod === 'shift') hasShift = true;
    else if (mod === 'alt') hasAlt = true;
    else mainKey = KEY_ALIASES[part] ?? part;
  }

  // Normalize Shift+/ and ? to `shift+?` so display and conflict detection stay consistent.
  if (mainKey === '?') {
    hasShift = true;
  } else if (mainKey === '/' && hasShift) {
    mainKey = '?';
  }

  if (!mainKey) return '';
  const out: string[] = [];
  if (hasMod) out.push('mod');
  if (hasShift) out.push('shift');
  if (hasAlt) out.push('alt');
  out.push(mainKey);
  return out.join('+');
}

/** Convert a recorded `Set<string>` from `useRecordHotkeys` into a normalized shortcut combo (or empty if only modifiers). */
export function comboFromRecordedKeys(keys: ReadonlySet<string>): string {
  const parts = Array.from(keys).map((k) => k.trim().toLowerCase()).filter(Boolean);
  const hasNonModifier = parts.some((p) => !MODIFIER_KEYS.has(p));
  if (!hasNonModifier) return '';
  return normalizeShortcutCombo(parts.join('+'));
}

/** Convert our canonical combo into a binding string accepted by `react-hotkeys-hook` (`useKey: false` code mode). */
export function toHotkeysHookBinding(combo: string): string {
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized) return '';
  const parts = normalized.split('+');
  const key = parts[parts.length - 1];
  const mappedKey =
    key === '?' || key === '/'
      ? 'slash'
      : key === ','
        ? 'comma'
        : key === '.'
          ? 'period'
          : key === ';'
            ? 'semicolon'
            : key === '-'
              ? 'minus'
              : key === '='
                ? 'equal'
                : key === '['
                  ? 'bracketleft'
                  : key === ']'
                    ? 'bracketright'
                    : key === '\\'
                      ? 'backslash'
                      : key === '`'
                        ? 'backquote'
                        : key;
  return [...parts.slice(0, -1), mappedKey].join('+');
}

/** Convert our canonical combo into OpenReel's `keyboardShortcuts` syntax (`cmd` instead of `mod`, `?` without extra `shift`). */
export function toOpenReelCombo(combo: string): string {
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized) return '';
  if (normalized === 'shift+?') return '?';
  return normalized
    .split('+')
    .map((p) => (p === 'mod' ? 'cmd' : p))
    .join('+');
}

/** Human-readable key combo label for UI badges. */
export function formatShortcutForDisplay(combo: string): string {
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized) return '';
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const labels: Record<string, string> = {
    mod: isMac ? '⌘' : 'Ctrl',
    shift: isMac ? '⇧' : 'Shift',
    alt: isMac ? '⌥' : 'Alt',
    space: 'Space',
    escape: 'Esc',
    enter: 'Enter',
    arrowleft: '←',
    arrowright: '→',
    arrowup: '↑',
    arrowdown: '↓',
  };
  return normalized
    .split('+')
    .map((p) => labels[p] ?? (p.length === 1 ? p.toUpperCase() : p))
    .join(isMac ? '' : '+');
}

export function loadShortcuts(overrides?: Record<string, string> | null): ShortcutMap {
  const result: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  if (overrides) {
    for (const meta of SHORTCUT_ACTIONS) {
      if (typeof overrides[meta.id] === 'string') {
        result[meta.id] = normalizeShortcutCombo(overrides[meta.id]);
      }
    }
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(SHORTCUTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        for (const meta of SHORTCUT_ACTIONS) {
          if (typeof parsed[meta.id] === 'string') {
            result[meta.id] = normalizeShortcutCombo(parsed[meta.id] as string);
          }
        }
      }
    } catch {
      // Ignore corrupt localStorage entries and fall back to defaults.
    }
  }
  return result;
}

export function saveShortcutsToStorage(map: ShortcutMap): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Storage quota or restricted browsing context; keep in-memory bindings active.
  }
}

export function resetShortcutsToDefault(): ShortcutMap {
  const defaults = { ...DEFAULT_SHORTCUTS };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(SHORTCUTS_STORAGE_KEY);
    } catch {
      // Ignore storage removal failure.
    }
  }
  return defaults;
}

/**
 * Detect whether `combo` collides with another action in the same or overlapping scope.
 * Global shortcuts overlap with workspace shortcuts since both are active inside workspaces.
 */
export function findShortcutConflict(
  map: ShortcutMap,
  actionId: ShortcutActionId,
  combo: string,
): ShortcutActionId | null {
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized) return null;
  const targetMeta = SHORTCUT_ACTIONS.find((a) => a.id === actionId);
  if (!targetMeta) return null;

  for (const meta of SHORTCUT_ACTIONS) {
    if (meta.id === actionId) continue;
    const sameOrOverlappingScope =
      meta.scope === targetMeta.scope || meta.scope === 'global' || targetMeta.scope === 'global';
    if (!sameOrOverlappingScope) continue;
    if (normalizeShortcutCombo(map[meta.id] ?? '') === normalized) {
      return meta.id;
    }
  }
  return null;
}

export function isShortcutActionId(id: string): id is ShortcutActionId {
  return SHORTCUT_ACTIONS.some((a) => a.id === id);
}
