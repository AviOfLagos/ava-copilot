import type { DataItem, DataStore } from '../data/store';

/**
 * What Ava did and what she needs (#434), kept so nothing he asks her is lost: Tasks, Today and the Inbox read it.
 *
 * - A request she worked on (a turn that used a tool) is a task of hers, done when she finished it, open when she
 *   could not. A plain question and answer is only the chat.
 * - When she cannot do something because a connection, key, permission or tool is missing, the Inbox says what she
 *   needs, once, so he does not have to remember it. She files it herself (`need_from_avi`); when her answer says she
 *   cannot and she filed nothing, it is filed from her answer.
 *
 * Plain code, no model: a missing record is a bug here, never a model's choice.
 */

// Tools that only keep or read her own notes: a turn with only these is talk, not a task
const NOT_WORK = new Set(['remember', 'recall', 'forget', 'current_time', 'need_from_avi', 'ask_avi', 'tell_parent']);
const TITLE_MAX = 120;
const NOTES_MAX = 1500;
// The same request asked again soon (a retry, an edit) updates its task instead of adding one
const SAME_TASK_MS = 15 * 60_000;

export interface TurnEnded {
  chatId: string;
  // His words for this turn
  request: string;
  // Her answer, or the error he saw
  answer: string;
  tools: readonly { name: string; ok: boolean }[];
  failed: boolean;
  // The chat's workspace: her task goes there too (none: General)
  workspaceId?: string | null;
  // When the turn started: a need she filed since then counts
  startedAt: number;
  at: number;
}

/** A task's name from his words: the first line, short. */
export function requestTitle(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return 'A request in the chat';
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

// "I can't", "I cannot", "I don't have access", "I'm not able to", "not connected", "I have no way to"
const CANNOT =
  /\b(?:I\s+(?:can(?:'|’)?t|cannot|can\s+not|am\s+unable|(?:'|’)?m\s+unable|am\s+not\s+able|(?:'|’)?m\s+not\s+able|do(?:n(?:'|’)?t|\s+not)\s+have\s+(?:access|a\s+way|the\s+(?:tool|ability|permission|key))|have\s+no\s+(?:access|way|tool))|(?:is|isn(?:'|’)?t|are|aren(?:'|’)?t)\s+(?:not\s+)?connected|no\s+(?:access|connection)\s+to)\b/i;
// Words that make "I can't" about a missing capability, not a refusal of a harmful or impossible ask
const MISSING =
  /\b(access|connect|connected|connection|connector|tool|key|token|permission|sign(?:ed)?\s+in|log(?:ged)?\s+in|account|integration|set\s+up|install|enable|plug-?in|api)\b/i;

/**
 * The sentence of her answer that says she lacks a capability, or null. "I can't use GitHub: it is not connected" is
 * one; "I can't promise that" or "I can't help with that" is not.
 */
export function missingCapability(answer: string): string | null {
  const sentences = answer
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map(sentence => sentence.trim())
    .filter(Boolean);
  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    if (!CANNOT.test(sentence)) continue;
    // The reason is often the next sentence: "I can't open GitHub. It isn't connected."
    const withNext = [sentence, sentences[i + 1] ?? ''].join(' ').trim();
    if (MISSING.test(withNext)) return withNext.length > 300 ? `${withNext.slice(0, 299)}…` : withNext;
  }
  return null;
}

/** A local calendar day, as his Mac sees it (not UTC: a late-evening task is today's, not tomorrow's). */
export function localDate(at: number): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export class Activity {
  constructor(private readonly data: DataStore) {}

  /**
   * What she needs from him, in his Inbox (one open item per need: asking again brings it to the top). `chatId` is
   * where it came up, so the Inbox can open it.
   */
  need(what: string, why: string, chatId: string | null, at: number): { id: string; added: boolean } {
    const short = what.replace(/\s+/g, ' ').trim().slice(0, 140) || 'something to finish a task';
    const title = `Ava needs ${short.replace(/^(?:ava\s+)?needs?\s+/i, '')}`;
    const open = this.data
      .list('inbox')
      .find(
        item =>
          item.source === 'ava' &&
          item.facts.kind === 'need' &&
          item.facts.status !== 'done' &&
          item.title.toLowerCase() === title.toLowerCase(),
      );
    const facts: Record<string, string> = {
      kind: 'need',
      from: 'Ava',
      status: 'unread',
      priority: 'normal',
      date: localDate(at),
      ...(chatId ? { chatId } : {}),
    };
    const text = why.replace(/\s+/g, ' ').trim().slice(0, NOTES_MAX);
    if (open) {
      this.data.updateOwn('inbox', open.id, { text: text || open.text, facts: { ...open.facts, ...facts } }, at);
      return { id: open.id, added: false };
    }
    return { id: this.data.addOwn('inbox', title, text, facts, at).id, added: true };
  }

  /** A turn of his chat ended: its task, and a need when she said she cannot. */
  turnEnded(turn: TurnEnded): { task: string | null; need: string | null } {
    const work = turn.tools.some(step => !NOT_WORK.has(step.name));
    const cannot = turn.failed ? null : missingCapability(turn.answer);
    let need: string | null = null;
    if (cannot && !this.filedSince(turn.chatId, turn.startedAt)) {
      need = this.need(
        cannot,
        `From the chat, when you asked: “${requestTitle(turn.request)}”`,
        turn.chatId,
        turn.at,
      ).id;
    }
    if (!work && !cannot) return { task: null, need };
    const done = work && !cannot && !turn.failed;
    const title = requestTitle(turn.request);
    const notes = turn.answer.replace(/\s+\n/g, '\n').trim().slice(0, NOTES_MAX);
    const facts: Record<string, string> = {
      from: 'chat',
      chatId: turn.chatId,
      status: done ? 'done' : 'todo',
      ...(done ? { doneOn: localDate(turn.at) } : {}),
      ...(cannot ? { blocked: 'needs something from you' } : {}),
      ...(turn.workspaceId ? { workspaceId: turn.workspaceId } : {}),
    };
    const same = this.data
      .list('tasks')
      .find(
        item =>
          item.source === 'ava' &&
          item.facts.chatId === turn.chatId &&
          item.title === title &&
          turn.at - item.updatedAt < SAME_TASK_MS,
      );
    if (same) {
      this.data.updateOwn('tasks', same.id, { text: notes, facts: { ...same.facts, ...facts } }, turn.at);
      return { task: same.id, need };
    }
    return { task: this.data.addOwn('tasks', title, notes, facts, turn.at).id, need };
  }

  /** What she did today, newest first: her tasks touched since his midnight. */
  doneToday(
    dayStart: number,
    max = 30,
  ): { title: string; at: number; status: 'done' | 'open'; chatId: string | null }[] {
    return this.data
      .list('tasks')
      .filter(item => item.source === 'ava' && item.updatedAt >= dayStart)
      .slice(0, max)
      .map((item: DataItem) => ({
        title: item.title,
        at: item.updatedAt,
        status: item.facts.status === 'done' ? ('done' as const) : ('open' as const),
        chatId: item.facts.chatId ?? null,
      }));
  }

  private filedSince(chatId: string, since: number): boolean {
    return this.data
      .list('inbox')
      .some(
        item =>
          item.source === 'ava' &&
          item.facts.kind === 'need' &&
          item.facts.chatId === chatId &&
          item.updatedAt >= since,
      );
  }
}
