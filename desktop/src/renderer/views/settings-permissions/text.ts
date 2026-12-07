import type { PermissionLogEntry, PermissionTool } from '@protocol';
import type { MacPermissionState } from '../../../shared/ipc';

/** Words of Settings › Permissions (docs/desktop-chat-parity.md, PR 2), kept apart so tests can read them. */

export const MODES = [
  {
    id: 'ask',
    label: 'Ask first',
    hint: 'Each tool follows its own rule below. Messages to other people always ask.',
  },
  {
    id: 'auto',
    label: 'Auto-accept changes',
    hint: 'Her own notes, your tasks and her jobs change without asking, even where a rule says Ask first.',
  },
  {
    id: 'read-only',
    label: 'Read-only',
    hint: 'She only looks: nothing is changed or sent, and nothing goes to the browser or a connected service. Tasks you start in the browser’s own panel ask there.',
  },
] as const;

export const POLICY_LABELS = { ask: 'Ask first', always: 'Always allow', off: 'Off' } as const;

export const KIND_TITLES: Record<PermissionTool['kind'], string> = {
  read: 'Looks only',
  change: 'Changes notes and tasks',
  send: 'Reaches other people',
  act: 'Hands work to the browser or a service',
};

const OUTCOMES: Record<string, string> = {
  ran: 'Done',
  'allowed-once': 'You allowed it once',
  'allowed-always': 'You allowed it, always',
  'auto-approved': 'Done without asking: Auto was on',
  denied: 'You said no',
  off: 'Not done: turned off',
  'read-only': 'Not done: Read-only',
  'could-not-ask': 'Not done: could not ask you',
  'not-done': 'Not done',
  failed: 'Failed',
};
export const outcomeLabel = (entry: PermissionLogEntry) => OUTCOMES[entry.outcome] ?? entry.outcome;
export const outcomeTone = (entry: PermissionLogEntry): 'ok' | 'muted' | 'warn' =>
  entry.outcome === 'ran' || entry.outcome.startsWith('allowed') || entry.outcome === 'auto-approved'
    ? 'ok'
    : entry.outcome === 'denied'
      ? 'muted'
      : 'warn';

/** Where a log entry came from, in his words. */
export function placeLabel(conversation: string): string {
  if (conversation.startsWith('dc_')) return 'Ava window';
  if (conversation.startsWith('ag:')) return 'An agent';
  if (conversation.startsWith('job:')) return 'A job';
  if (conversation.startsWith('wa:')) return 'WhatsApp';
  return 'Ava';
}

export const MAC_ROWS = [
  { id: 'microphone', label: 'Microphone', hint: 'Talking to Ava in this window.' },
  { id: 'calendars', label: 'Calendars', hint: 'Reading your Mac’s calendars for meetings and plans.' },
  { id: 'screen', label: 'Screen recording', hint: 'Ava does not use this yet. Nothing to do.' },
  { id: 'accessibility', label: 'Accessibility', hint: 'Ava does not use this yet. Nothing to do.' },
] as const;

export const MAC_STATES: Record<MacPermissionState, string> = {
  granted: 'Allowed',
  denied: 'Not allowed',
  'not-determined': 'Not asked yet',
  restricted: 'Blocked by this Mac’s settings',
  unknown: 'Unknown',
};

/** The calendar access Ava Brain reads, in the same words. */
export function calendarState(access: string): MacPermissionState {
  if (access === 'granted') return 'granted';
  if (access === 'not_determined') return 'not-determined';
  if (access === 'restricted') return 'restricted';
  if (access === 'denied' || access === 'write_only') return 'denied';
  return 'unknown';
}
