/**
 * What he chose about the floor (#45), about this Mac, so kept in the window like the Mac voice: how long another
 * agent waits after one has spoken, and which agents are muted. Changes are announced so the chat's voice picks them up.
 */
import { DEFAULT_HANDOFF_MS } from './floor';

export const FLOOR_PAUSE_KEY = 'ava.floorPauseMinutes';
export const FLOOR_MUTED_KEY = 'ava.floorMuted';
export const FLOOR_PREFS_EVENT = 'ava-floor-prefs';

export const PAUSE_CHOICES = [
  { value: '0', label: 'No wait' },
  { value: '1', label: '1 minute' },
  { value: '2', label: '2 minutes' },
  { value: '5', label: '5 minutes' },
  { value: '10', label: '10 minutes' },
] as const;

export function floorPauseMinutes(): number {
  const raw = Number(localStorage.getItem(FLOOR_PAUSE_KEY));
  return localStorage.getItem(FLOOR_PAUSE_KEY) !== null && Number.isFinite(raw) && raw >= 0
    ? raw
    : DEFAULT_HANDOFF_MS / 60_000;
}

export function setFloorPauseMinutes(minutes: number): void {
  localStorage.setItem(FLOOR_PAUSE_KEY, String(minutes));
  window.dispatchEvent(new Event(FLOOR_PREFS_EVENT));
}

export function mutedAgents(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(FLOOR_MUTED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function setAgentMuted(id: string, on: boolean): void {
  const rest = mutedAgents().filter(known => known !== id);
  localStorage.setItem(FLOOR_MUTED_KEY, JSON.stringify(on ? [...rest, id] : rest));
  window.dispatchEvent(new Event(FLOOR_PREFS_EVENT));
}
