import dayjs from 'dayjs';
import duration from 'dayjs/plugin/duration';
import relativeTime from 'dayjs/plugin/relativeTime';
import 'dayjs/locale/zh-cn';
import 'dayjs/locale/en';

import i18n from '@/i18n';

dayjs.extend(duration);
dayjs.extend(relativeTime);

const currentLocale = (): 'zh-cn' | 'en' => (i18n.language?.toLowerCase().startsWith('en') ? 'en' : 'zh-cn');

/** Format seconds into mm:ss clock string using dayjs duration plugin. */
export function formatClock(
  seconds?: number | null,
  options?: { emptyOnFalsy?: boolean; padMinutes?: boolean; round?: boolean },
): string {
  if (seconds == null || !Number.isFinite(seconds)) return '';
  if (options?.emptyOnFalsy && !seconds) return '';
  const safe = Math.max(0, options?.round ? Math.round(seconds) : Math.floor(seconds));
  const dur = dayjs.duration(safe, 'seconds');
  const mins = Math.floor(dur.asMinutes());
  const secs = dur.seconds();
  const minStr = options?.padMinutes ? String(mins).padStart(2, '0') : String(mins);
  return `${minStr}:${String(secs).padStart(2, '0')}`;
}

/** Format human-readable duration localized for zh-CN / en via dayjs duration + i18next. */
export function formatDuration(seconds?: number | null, style: 'full' | 'compact' = 'full'): string {
  if (seconds == null || !Number.isFinite(seconds)) return '';
  const loc = currentLocale();
  const total = Math.max(0, Math.round(seconds));
  const dur = dayjs.duration(total, 'seconds');
  if (style === 'compact') {
    if (total < 60) return loc === 'en' ? `${total}s` : `${total} 秒`;
    const mins = Math.floor(dur.asMinutes());
    return loc === 'en' ? `${mins} min` : `${mins} 分钟`;
  }
  if (total < 60) return loc === 'en' ? `${total}s` : `${total} 秒`;
  if (total < 3600) {
    const m = dur.minutes();
    const s = dur.seconds();
    return loc === 'en' ? `${m}m ${s}s` : `${m} 分 ${s} 秒`;
  }
  const h = Math.floor(dur.asHours());
  const m = dur.minutes();
  return loc === 'en' ? `${h}h ${m}m` : `${h} 小时 ${m} 分`;
}

/** Format ISO timestamp into localized relative time via dayjs relativeTime + i18next. */
export function formatRelativeTime(iso?: string, kind: 'plain' | 'edited' | 'updated' = 'plain'): string {
  if (!iso) return '';
  const parsed = dayjs(iso);
  if (!parsed.isValid()) return '';
  const loc = currentLocale();
  const localized = parsed.locale(loc);
  const diffSec = Math.max(0, dayjs().diff(localized, 'second'));
  if (kind === 'edited') {
    if (diffSec < 60) return loc === 'en' ? 'Edited just now' : '刚刚编辑';
    return loc === 'en' ? `Edited ${localized.fromNow()}` : `已编辑 ${localized.fromNow()}`;
  }
  if (kind === 'updated') {
    if (diffSec < 3600) return loc === 'en' ? 'Updated just now' : '刚刚更新';
    return loc === 'en' ? `Updated ${localized.fromNow()}` : `${localized.fromNow()}更新`;
  }
  return localized.fromNow();
}

export function formatShortDuration(frames: number, fps: number): string {
  return formatClock(frames / fps, { padMinutes: true, round: true });
}

export const formatSeconds = (s: number): string => formatClock(s, { padMinutes: true });

/** 项目自己的帧率。 */
export const fpsOf = (project: { settings: Record<string, unknown>; timeline_data?: { fps: { num: number; den: number } } }): number => {
  const fps = project.timeline_data?.fps ?? (project.settings.fps as { num: number; den: number });
  return fps.num / fps.den;
};
