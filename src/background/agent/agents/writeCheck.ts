import type { AgentContext } from '../types';
import { splitUserTextAndAttachments } from '../messages/utils';

/**
 * "Done" for a task that asked to send or write something, when nothing was sent or written (30 Nov): the model
 * answered as if a WhatsApp reply had been drafted when no draft action had run. Such a "done" is turned back into
 * a plan once per task; the second "done" is taken as it is, so a task that really cannot be done still finishes.
 */

// A task that asks for something to be sent, written or put somewhere: the verb as a request, at the start of the
// task or of a clause ("reply to her", "scroll up and draft a reply", "can you send it"), never a noun or a question
// about the past ("what was his reply", "read the latest post", "who did I send it to")
const WRITE_TASK =
  /(?:^|[.,;:!?\n]\s*|\b(?:please|pls|and|then|also|now|just|can you|could you|would you|go ahead and)\s+)(?:send|reply|respond|draft|compose|post|publish|submit|upload|forward|write (?:back|to|a|an)|message (?:him|her|them)|tell (?:him|her|them))\b/i;

// Actions whose name says they write, send or change something
const WRITE_ACTION = /(input_text|send|draft|reply|post|publish|submit|upload|compose|create|update|fill|save|write)/i;

export function asksForWrite(task: string | undefined): boolean {
  if (!task) return false;
  // Only the user's own words: attached files say nothing about what they asked for
  return WRITE_TASK.test(splitUserTextAndAttachments(task).userText.trim());
}

/** Whether an action of this task matching `actionName`, this run or a prior one, ran without an error. */
export function ranAnActionThisTask(
  context: Pick<AgentContext, 'history' | 'taskHistoryStart'>,
  actionName: RegExp,
): boolean {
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
      // An action with no result of its own never ran; nor did one whose place holds the navigator's "Something new
      // appeared" (the step stopped there because the page changed)
      const result = record.result[i];
      const skipped = !result || /^Something new appeared after action/.test(result.extractedContent ?? '');
      return !!name && actionName.test(name) && !skipped && !result.error;
    });
    if (ok) return true;
  }
  return false;
}

/** Whether an action of this task typed, wrote or sent something (one that ran without an error). */
export function wroteThisTask(context: Pick<AgentContext, 'isMidForm' | 'history' | 'taskHistoryStart'>): boolean {
  if (context.isMidForm(Number.MAX_SAFE_INTEGER)) return true;
  return ranAnActionThisTask(context, WRITE_ACTION);
}

export const WRITE_NOT_DONE_STEPS =
  'If the user asked you to send, reply, draft or post something: no action in this task has done that yet, so it is not done. Do it now with the action meant for it, or, if it cannot be done (no action can do it, or it failed), finish and say plainly that it was NOT done and why. If the user only asked a question or to read something, finish with the answer. Never say something was sent or drafted when it was not.';
