import type { ActiveHours, AudienceCaps, AudienceLogEntry, LogKind } from '@extension/storage';

/**
 * A person's pace, in plain code: active hours, a cap per day for each kind of action, at most a few follows an hour,
 * and a gap between any two actions. These are limits, not a disguise: nothing here hides that Ava does the work.
 */

// The least time between two actions of any kind on one workspace
export const MIN_GAP_MS = 4 * 60_000;
// The least time between two page reads
export const READ_GAP_MS = 2 * 60_000;
const HOUR_MS = 60 * 60_000;

/** The local clock, passed in so tests can fix it. */
export interface LocalClock {
  // 0–23
  hour(at: number): number;
  // 0 Sunday … 6 Saturday
  weekday(at: number): number;
  // YYYY-MM-DD, local
  day(at: number): string;
}

export const systemClock: LocalClock = {
  hour: at => new Date(at).getHours(),
  weekday: at => new Date(at).getDay(),
  day: at => {
    const date = new Date(at);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  },
};

/** Whether `at` is inside his active hours. */
export function inActiveHours(hours: ActiveHours, at: number, clock: LocalClock = systemClock): boolean {
  if (!hours.days.includes(clock.weekday(at))) return false;
  const hour = clock.hour(at);
  return hours.start <= hours.end ? hour >= hours.start && hour < hours.end : hour >= hours.start || hour < hours.end;
}

const ACTIONS: readonly LogKind[] = ['follow', 'like', 'reply'];

export type PaceKind = 'follow' | 'like' | 'reply' | 'read';

export type PaceAnswer =
  { ok: true } | { ok: false; reason: 'hours' | 'day-cap' | 'hour-cap' | 'gap'; until: number | null };

/**
 * Whether one more action of this kind may run now. Counts only actions that went through (`ok`), and only today's
 * (local day) for the day caps. `until` says when to look again, when that can be known.
 */
export function mayAct(
  kind: PaceKind,
  inputs: { caps: AudienceCaps; hours: ActiveHours; log: readonly AudienceLogEntry[] },
  now: number,
  clock: LocalClock = systemClock,
): PaceAnswer {
  const { caps, hours, log } = inputs;
  if (!inActiveHours(hours, now, clock)) return { ok: false, reason: 'hours', until: null };
  const today = clock.day(now);
  const done = log.filter(entry => entry.ok);
  const todayOf = (kinds: readonly LogKind[]) =>
    done.filter(entry => kinds.includes(entry.kind) && clock.day(entry.at) === today).length;

  if (kind === 'read') {
    if (todayOf(['read', 'discover']) >= caps.readsPerDay) return { ok: false, reason: 'day-cap', until: null };
    const lastRead = Math.max(0, ...done.filter(e => e.kind === 'read' || e.kind === 'discover').map(e => e.at));
    if (now - lastRead < READ_GAP_MS) return { ok: false, reason: 'gap', until: lastRead + READ_GAP_MS };
    return { ok: true };
  }

  const cap = kind === 'follow' ? caps.followsPerDay : kind === 'like' ? caps.likesPerDay : caps.repliesPerDay;
  if (todayOf([kind]) >= cap) return { ok: false, reason: 'day-cap', until: null };
  if (kind === 'follow') {
    const lastHour = done.filter(entry => entry.kind === 'follow' && now - entry.at < HOUR_MS);
    if (lastHour.length >= caps.followsPerHour) {
      const oldest = Math.min(...lastHour.map(entry => entry.at));
      return { ok: false, reason: 'hour-cap', until: oldest + HOUR_MS };
    }
  }
  const lastAction = Math.max(0, ...done.filter(entry => ACTIONS.includes(entry.kind)).map(entry => entry.at));
  if (now - lastAction < MIN_GAP_MS) return { ok: false, reason: 'gap', until: lastAction + MIN_GAP_MS };
  return { ok: true };
}

/** Limits he may set, so a typo cannot turn the pace into a flood. */
export const CAP_LIMITS: Record<keyof AudienceCaps, number> = {
  followsPerHour: 3,
  followsPerDay: 40,
  likesPerDay: 60,
  repliesPerDay: 20,
  readsPerDay: 80,
};

export function clampCaps(caps: AudienceCaps): AudienceCaps {
  const out = { ...caps };
  for (const key of Object.keys(CAP_LIMITS) as (keyof AudienceCaps)[]) {
    const value = Math.floor(Number(caps[key]));
    out[key] = Number.isFinite(value) ? Math.max(0, Math.min(CAP_LIMITS[key], value)) : 0;
  }
  return out;
}

export function cleanHours(hours: ActiveHours): ActiveHours {
  const hour = (value: number, fallback: number) =>
    Number.isInteger(value) && value >= 0 && value <= 23 ? value : fallback;
  const days = [...new Set(hours.days.filter(day => Number.isInteger(day) && day >= 0 && day <= 6))].sort();
  return { start: hour(hours.start, 9), end: hour(hours.end, 18), days };
}
