import type { AgentContext } from '../types';
import { splitUserTextAndAttachments } from '../messages/utils';
import { ranAnActionThisTask } from './writeCheck';

/**
 * The read-side mirror of writeCheck.ts (#262): "done" for a task that asked to find, read or look something up,
 * when nothing was actually read, found or searched — the model answers from what it expects to be there instead
 * of from a page it opened. Turned back into a plan once per task; the second "done" is taken as it is, so a task
 * that really cannot be done still finishes.
 */

// A task that asks to find, read or look something up: the verb as a request, at the start of the task or of a
// clause, never a noun or a statement about something already known ("the report says", "my number is")
const READ_TASK =
  /(?:^|[.,;:!?\n]\s*|\b(?:please|pls|and|then|also|now|just|can you|could you|would you|go ahead and)\s+)(?:find|search|look (?:up|for)|check|read|catalog|summari[sz]e|extract|scrape|fetch|lookup)\b/i;

// Actions whose name says they read, searched or extracted something from a page or chat
const READ_ACTION = /(cache_content|search|read|unread|find|lookup|look_up|fetch|scrape|extract)/i;

export function asksForRead(task: string | undefined): boolean {
  if (!task) return false;
  // Only the user's own words: attached files say nothing about what they asked for
  return READ_TASK.test(splitUserTextAndAttachments(task).userText.trim());
}

/** Whether an action of this task read, searched or extracted something (one that ran without an error). */
export function readThisTask(context: Pick<AgentContext, 'history' | 'taskHistoryStart'>): boolean {
  return ranAnActionThisTask(context, READ_ACTION);
}

export const READ_NOT_DONE_STEPS =
  'If the user asked you to find, read, check or look something up: no action in this task has actually read, searched or extracted anything yet, so there is nothing to answer from. Do it now with the action meant for it, or, if it cannot be done (no action can do it, or it failed), finish and say plainly that it could NOT be found and why. Never answer as if you read or found something you did not.';
