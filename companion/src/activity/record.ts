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
const NOT_WORK = new Set([
  'remember',
  'recall',
  'forget',
  'current_time',
  'need_from_avi',
  'ask_avi',
  'tell_parent',
  // Reading his own lists back is an answer, not a task
  'search_knowledge',
  'read_inbox',
  'list_tasks',
  'find_people',
]);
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
  // He pressed Stop: not finished, whatever ran before it
  stopped?: boolean;
  // Outside content (a page, an email) came in this turn: her answer may carry its words, so no need is filed from it
  outside?: boolean;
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

// She says she cannot: "I can't / couldn't / am unable / I'm not able", "I don't have …", "not connected", "no access to"
const APOS = "(?:'|’)";
const CANNOT = new RegExp(
  [
    `\\bI\\s+(?:can${APOS}?t|cannot|can\\s+not|couldn${APOS}?t|could\\s+not|am\\s+unable|am\\s+not\\s+able)\\b`,
    `\\bI${APOS}m\\s+(?:unable|not\\s+able)\\b`,
    // A negation is needed: "Slack is connected" is good news
    `\\b(?:not|isn${APOS}t|aren${APOS}t|never\\s+been)\\s+(?:yet\\s+)?(?:connected|linked|signed\\s+in|logged\\s+in|set\\s+up)\\b`,
    `\\bno\\s+(?:access|connection)\\s+to\\b`,
  ].join('|'),
  'i',
);
// "I don't have a GitHub connection", "I have no Slack access": a missing thing named within a few words
const LACKS = new RegExp(
  `\\bI\\s+(?:don${APOS}t\\s+have|do\\s+not\\s+have|have\\s+no|haven${APOS}t\\s+got)\\s+(?:(?:a|an|the|any|your)\\s+)?(?:[\\w.-]+\\s+){0,3}?(?:access|connection|connector|integration|key|token|permission|tool|way\\s+to\\s+(?:reach|open|use|connect))\\b`,
  'i',
);
// Words that make "I can't" about a missing capability, in the same sentence. Not "account" or "find": "I can't find
// that in your account" is an answer, not a need
const MISSING =
  /\b(?:access|connect|connected|connection|connector|tool|key|token|permission|sign(?:ed)?\s+in|log(?:ged)?\s+in|integration|plug-?in|linked|set\s+up)\b/i;

function saysMissing(sentence: string): boolean {
  return LACKS.test(sentence) || (CANNOT.test(sentence) && MISSING.test(sentence));
}

/**
 * The sentence of her answer that says she lacks a capability, or null. "I can't use GitHub: it is not connected" is
 * one; "I can't promise that", "I can't find that meeting" and "Slack is connected" are not. When the reason is its own
 * sentence ("I can't open GitHub. It isn't connected."), the two are kept together.
 */
export function missingCapability(answer: string): string | null {
  const sentences = answer
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map(sentence => sentence.trim())
    .filter(Boolean);
  for (let i = 0; i < sentences.length; i++) {
    if (!saysMissing(sentences[i])) continue;
    const before = sentences[i - 1];
    const found = before && CANNOT.test(before) && !saysMissing(before) ? `${before} ${sentences[i]}` : sentences[i];
    return found.length > 300 ? `${found.slice(0, 299)}…` : found;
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

  /**
   * A connection that worked has stopped (#12): one open Inbox item per connection, which opens Connections. Filed
   * again it is brought to the top with the newest words.
   */
  connectionDropped(connection: string, name: string, line: string, at: number): string {
    const title = `${name} stopped working`;
    const text = `${line} Open Connections to fix it.`.slice(0, NOTES_MAX);
    const facts: Record<string, string> = {
      kind: 'need',
      from: 'Ava',
      status: 'unread',
      priority: 'normal',
      date: localDate(at),
      place: 'connections',
      connection,
    };
    const open = this.data
      .list('inbox')
      .find(item => item.source === 'ava' && item.facts.connection === connection && item.facts.status !== 'done');
    if (open) {
      this.data.updateOwn('inbox', open.id, { text, facts: { ...open.facts, ...facts } }, at);
      return open.id;
    }
    return this.data.addOwn('inbox', title, text, facts, at).id;
  }

  /** The connection works again (or he turned it off): its Inbox item is done. */
  connectionBack(itemId: string, at: number): void {
    const open = this.data.list('inbox').find(item => item.id === itemId && item.source === 'ava');
    if (!open || open.facts.status === 'done') return;
    this.data.updateOwn('inbox', open.id, { facts: { ...open.facts, status: 'done' } }, at);
  }

  /** A turn of his chat ended: its task, and a need when she said she cannot. */
  turnEnded(turn: TurnEnded): { task: string | null; need: string | null } {
    const work = turn.tools.some(step => !NOT_WORK.has(step.name));
    const cannot = turn.failed || turn.stopped ? null : missingCapability(turn.answer);
    let need: string | null = null;
    if (cannot && !turn.outside && !this.filedSince(turn.chatId, turn.startedAt)) {
      need = this.need(
        cannot,
        `From the chat, when you asked: “${requestTitle(turn.request)}”`,
        turn.chatId,
        turn.at,
      ).id;
    }
    if (!work && !cannot) return { task: null, need };
    const done = work && !cannot && !turn.failed && !turn.stopped;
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

  /** What she did today, newest first: the tasks his chats made, touched since his midnight. */
  doneToday(
    dayStart: number,
    max = 30,
  ): { title: string; at: number; status: 'done' | 'open'; chatId: string | null }[] {
    return this.data
      .list('tasks')
      .filter(item => item.source === 'ava' && item.facts.from === 'chat' && item.updatedAt >= dayStart)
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
