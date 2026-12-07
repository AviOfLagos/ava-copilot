/** "HH:MM" from an hour and minute, or null when either is not a time of day. */
export function clock(hour: unknown, minute: unknown): string | null {
  if (typeof hour !== 'number' || typeof minute !== 'number') return null;
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59)
    return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** An hour and minute from "HH:MM", or null. */
export function fromClock(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

/** A stored "HH:MM", or null for anything else (an old or broken value shows as no time). */
export const timeOrNull = (value: unknown): string | null =>
  typeof value === 'string' && fromClock(value) ? value : null;

/** Minutes from a stored number of seconds, as the extension shows them (0.5 steps). */
export const minutesOf = (seconds: unknown, fallback: number): number =>
  typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds / 30) / 2 : fallback;
