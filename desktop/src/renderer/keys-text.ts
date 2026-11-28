import type { KeysActivity, KeysRun } from '@protocol';

/** Plain words for the Keys view (#61): nothing here decides anything, it only reads what Ava Brain sent. */

export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function left(until: number, now: number): string {
  const seconds = Math.max(0, Math.round((until - now) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)} min left` : `${seconds} s left`;
}

const RUN_STATE: Record<KeysRun['state'], string> = {
  waiting: 'Waiting for your Touch ID',
  ok: 'Ran',
  denied: 'You said no',
  failed: 'Did not run',
};
export const runState = (state: KeysRun['state']) => RUN_STATE[state];

const ACTION: Record<string, string> = {
  run_with_secrets: 'Ran with secrets',
  ask_human: 'Asked you',
  switch_account: 'Switched account',
  list_secrets: 'Listed names',
  run: 'Vault run',
  share: 'Vault share',
  set: 'Secret saved',
  rm: 'Secret removed',
  import: 'Secrets imported',
};

/** One line of the log: who, what, how it ended, and which names (never a value). */
export function activityLine(entry: KeysActivity): { who: string; what: string; outcome: string; names: string } {
  return {
    who: entry.source === 'vault' ? 'offboard' : (entry.agent ?? 'an agent'),
    what: `${ACTION[entry.action] ?? entry.action}${entry.what ? `: ${entry.what}` : ''}`,
    outcome: entry.outcome,
    names: entry.names.join(', '),
  };
}

/** Whether an outcome is good, refused or a failure, for its colour. */
export function outcomeTone(outcome: string): 'ok' | 'hold' | 'off' {
  if (['ok', 'done', 'approved'].includes(outcome)) return 'ok';
  if (['denied', 'cant', 'timeout', 'cancelled'].includes(outcome)) return 'hold';
  return 'off';
}
