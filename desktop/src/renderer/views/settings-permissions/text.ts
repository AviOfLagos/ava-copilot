import type { PermissionLogEntry, PermissionRule, PermissionTool } from '@protocol';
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

/** What he reads before Auto-accept goes on: what it skips, what still asks, and that a banner stays up. */
export const AUTO_CONFIRM =
  'Auto-accept lets Ava change her notes, your tasks and her jobs without asking you, even where a rule says Ask first. Messages to people, your connected services and anything after she read a page or file still ask. A banner stays at the top of Ava while it is on.';

/** The banner shown on every screen while a mode that skips asks is on. */
export const AUTO_BANNER = 'Auto-accept is on: Ava changes notes, tasks and jobs without asking.';

export const PAIR_AGAIN_HINT =
  'Ava Copilot in Chrome pairs on its own only the first time. To pair a new or reinstalled browser, click here, then open Ava Copilot’s settings in it within 5 minutes.';

/** While a browser may pair on its own, and until when. */
export const pairAgainOpen = (until: number) =>
  `A browser can pair until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Open Ava Copilot’s settings in it now.`;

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
  'allowed-job': 'You allowed it for that job',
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

// Why calls went as they did (#176), in the order shown: what went ahead, what asked him, what was refused
const REASONS: [string, string][] = [
  ['rule', 'went ahead on your Always allow'],
  ['default', 'went ahead by default'],
  ['auto', 'went ahead in Auto mode'],
  ['job', 'went ahead: allowed for that job'],
  ['cost', 'asked: could cost more or repeat'],
  ['helper', 'refused: a helper was not given this'],
  ['asked', 'asked you first'],
  ['send-asks', 'a message, so asked you'],
  ['too-long', 'asked; too long to allow always'],
  ['tainted', 'not done: read outside content'],
  ['unattended', 'not done: could not ask you'],
  ['off', 'not done: turned off'],
  ['read-only', 'not done: Read-only'],
  ['protected', 'blocked: a protected file or folder'],
  ['unconfirmed', 'blocked: a setting change you did not confirm'],
];

/** The log's counts by reason as one line ("12 went ahead on your Always allow · 3 asked you first"), or null. */
export function reasonsLine(reasons: Record<string, number>): string | null {
  const parts = REASONS.filter(([code]) => (reasons[code] ?? 0) > 0).map(
    ([code, label]) => `${reasons[code]} ${label}`,
  );
  return parts.length ? parts.join(' · ') : null;
}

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

/** When a site's rule was last used, in his words. */
/** What a rule covers, as he reads it: a site, or every use of the tool. */
export const ruleTarget = (rule: PermissionRule) => (rule.scope === '*' ? 'Every time' : rule.scope);

/** When a rule ends and Ava asks again. */
export function ruleEnds(rule: PermissionRule, now = Date.now()): string {
  if (rule.expiresAt === null) return 'No end date';
  const days = Math.ceil((rule.expiresAt - now) / 86_400_000);
  return days <= 1 ? 'Ends today' : `Ends in ${days} days`;
}

export function ruleUse(rule: PermissionRule, now = Date.now()): string {
  if (rule.lastUsedAt === null) return 'Not used yet';
  const days = Math.floor((now - rule.lastUsedAt) / 86_400_000);
  const when = days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  return `Used ${rule.uses} time${rule.uses === 1 ? '' : 's'}, last ${when}`;
}

/** "Use your browser" with no rule of his: Ava's default lets his own chats use it, but not a job (permissions/gate.ts). */
export const unsetBrowser = (tool: PermissionTool): boolean =>
  tool.name === 'use_browser' && !tool.set && tool.policy === 'always';
