import type { AgentContext } from '../types';

/**
 * "Done" for a task that asked to send or write something, when nothing was sent or written (30 Nov): the model
 * answered as if a WhatsApp reply had been drafted when no draft action had run. Such a "done" is turned back into
 * a plan once per task; the second "done" is taken as it is, so a task that really cannot be done still finishes.
 */

// Words of a task that asks for something to be sent, written or put somewhere
const WRITE_TASK =
  /\b(send|reply|respond|draft|compose|post|publish|submit|upload|forward|write (back|to|a|an|the|him|her|them)|message (him|her|them)|tell (him|her|them))\b/i;

// Actions whose name says they write, send or change something
const WRITE_ACTION = /(input_text|send|draft|reply|post|publish|submit|upload|compose|create|update|fill|save|write)/i;

export function asksForWrite(task: string | undefined): boolean {
  return !!task && WRITE_TASK.test(task);
}

/** Whether an action of this task typed, wrote or sent something (one that ran without an error). */
export function wroteThisTask(context: Pick<AgentContext, 'isMidForm' | 'history' | 'taskHistoryStart'>): boolean {
  if (context.isMidForm(Number.MAX_SAFE_INTEGER)) return true;
  for (const record of context.history.history.slice(context.taskHistoryStart)) {
    if (!record.modelOutput) continue;
    let actions: unknown = [];
    try {
      actions = (JSON.parse(record.modelOutput) as { action?: unknown }).action ?? [];
    } catch {
      continue;
    }
    if (!Array.isArray(actions)) continue;
    const ok = actions.some((action, i) => {
      const name = action && typeof action === 'object' ? Object.keys(action)[0] : '';
      return !!name && WRITE_ACTION.test(name) && !record.result[i]?.error;
    });
    if (ok) return true;
  }
  return false;
}

export const WRITE_NOT_DONE_STEPS =
  'The task asks to send, write or post something, and no action in this task has done it yet, so it is not done. Do it now with the action meant for it. If it cannot be done (no action can do it, or it failed), finish and say plainly in the final answer that it was NOT done and why. Never say it was done when it was not.';
