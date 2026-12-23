const pad = (n: number) => String(n).padStart(2, '0');

export function formatShortDuration(frames: number, fps: number): string {
  const sec = Math.max(0, Math.round(frames / fps));
  return `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
}

export const formatSeconds = (s: number): string => `${pad(Math.floor(s / 60))}:${pad(Math.floor(s % 60))}`;

/** 项目自己的帧率。 */
export const fpsOf = (project: { settings: Record<string, unknown>; timeline_data?: { fps: { num: number; den: number } } }): number => {
  const fps = project.timeline_data?.fps ?? (project.settings.fps as { num: number; den: number });
  return fps.num / fps.den;
};
