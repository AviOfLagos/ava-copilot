import type { Db } from '../store/db';
import { median } from '../text';
import type { MessageRow } from '../voice/turns';
import { closes } from './closers';

/**
 * The likely next step with a person, from counts alone: whether they are waiting on the user, whether the user
 * promised something, and whether they answer faster somewhere else. A learned model can replace this behind the
 * same call once enough feedback is kept (docs/twin/research.md).
 */

export type ActionKind = 'reply' | 'follow_up' | 'move_app';

export interface NextAction {
  kind: ActionKind;
  score: number;
  why: string;
  platform: string;
  // For move_app: where they answer faster
  to?: string;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const PROMISE =
  /\b(i(?:'|’)?ll|i will|i go|will|lemme|let me|make i)\b.{0,40}\b(send|share|check|confirm|call|get back|revert|update|forward|pay|do (?:it|that)|sort)\b|\b(tomorrow|later today|tonight|by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in a (?:bit|minute|sec)|soon)\b/i;
const QUESTION = /\?|^\s*(?:who|what|when|where|why|how|can|could|will|would|are|is|do|did|have|has|shey|abi|wetin)\b/i;

export interface Thread {
  platform: string;
  rows: MessageRow[];
  // When the twin last read this chat; null when it was before that was kept
  readAt: number | null;
}

/** A person's own chats, one per app (never a group); with `newest`, only that many of each chat's last messages. */
export function threadsOf(db: Db, personId: number, newest?: number): Thread[] {
  const chats = db.all<{ id: number; platform: string; read_at: number | null }>(
    `SELECT c.id, c.platform, c.read_at FROM conversations c JOIN handles h ON h.id = c.handle_id
      WHERE h.person_id = ? AND c.is_group = 0`,
    personId,
  );
  const columns = 'id, conversation_id, mine, at, timed, text, kind';
  return chats.map(chat => ({
    platform: chat.platform,
    readAt: chat.read_at || null,
    rows: newest
      ? db
          .all<MessageRow>(
            `SELECT ${columns} FROM messages WHERE conversation_id = ? ORDER BY at DESC, id DESC LIMIT ?`,
            chat.id,
            newest,
          )
          .reverse()
      : db.all<MessageRow>(`SELECT ${columns} FROM messages WHERE conversation_id = ? ORDER BY at, id`, chat.id),
  }));
}

/** How long one side usually takes to answer the other in a chat, or null with too few answers to say. */
export function usualDelay(rows: MessageRow[], answerer: 'me' | 'them'): number | null {
  const delays: number[] = [];
  for (let index = 1; index < rows.length; index += 1) {
    const now = rows[index];
    const before = rows[index - 1];
    const answered = answerer === 'me' ? now.mine === 1 && before.mine === 0 : now.mine === 0 && before.mine === 1;
    if (!answered || !now.timed || !before.timed) continue;
    const delay = now.at - before.at;
    if (delay >= 0 && delay <= 3 * DAY) delays.push(delay);
  }
  return delays.length >= 3 ? median(delays) : null;
}

const ago = (ms: number) => {
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / 60_000))} min`;
  if (ms < 2 * DAY) return `${Math.round(ms / HOUR)} h`;
  return `${Math.round(ms / DAY)} days`;
};

/** The chat that moved last: where things stand with a person. `threads` must each hold a message. */
export const currentOf = (threads: Thread[]): Thread =>
  threads.reduce((latest, thread) =>
    thread.rows[thread.rows.length - 1].at > latest.rows[latest.rows.length - 1].at ? thread : latest,
  );

export function nextActions(db: Db, personId: number, now: number = db.now()): NextAction[] {
  return nextFrom(
    threadsOf(db, personId).filter(thread => thread.rows.length),
    now,
  );
}

/** The likely next steps, best first, from a person's chats (each holding a message). */
export function nextFrom(all: Thread[], now: number): NextAction[] {
  if (!all.length) return [];
  const actions: NextAction[] = [];
  const current = currentOf(all);
  const last = current.rows[current.rows.length - 1];
  const waited = Math.max(0, now - last.at);

  if (last.mine === 0) {
    const usual = usualDelay(current.rows, 'me') ?? HOUR;
    // A question stands with a line or two after it ("can you send it?", then "thanks")
    const theirs: MessageRow[] = [];
    for (let at = current.rows.length - 1; at >= 0 && theirs.length < 3 && current.rows[at].mine === 0; at -= 1) {
      theirs.push(current.rows[at]);
    }
    const asked = theirs.some(row => row.kind === 'text' && QUESTION.test(row.text));
    const overdue = waited / Math.max(usual, 5 * 60_000);
    // Already past the user's usual time to answer, or a question: they are waiting
    const score = Math.min(1, (asked ? 0.55 : 0.3) + 0.4 * Math.min(1, overdue / 2));
    actions.push({
      kind: 'reply',
      score,
      platform: current.platform,
      why: `${asked ? 'They asked something' : 'Their message'} ${ago(waited)} ago has no answer${
        overdue >= 1 ? `; you usually answer within ${ago(usual)}` : ''
      }.`,
    });
  } else {
    // "good night, see you soon" is a sign-off, not something the user said they would do
    const promised = last.kind === 'text' && PROMISE.test(last.text) && !closes(last.text);
    if (promised && waited >= 20 * HOUR) {
      actions.push({
        kind: 'follow_up',
        score: Math.min(1, 0.6 + 0.1 * Math.min(4, waited / DAY)),
        platform: current.platform,
        why: `You said you would get back to them ${ago(waited)} ago and have not written since.`,
      });
    }
    const asked = last.kind === 'text' && QUESTION.test(last.text);
    const usualHere = usualDelay(current.rows, 'them');
    if (asked && usualHere !== null && waited >= Math.max(2 * usualHere, 6 * HOUR)) {
      // They have not answered here for far longer than usual: is there an app where they answer faster?
      const faster = all
        .filter(thread => thread.platform !== current.platform)
        .map(thread => ({ platform: thread.platform, usual: usualDelay(thread.rows, 'them') }))
        .filter(
          (thread): thread is { platform: string; usual: number } => thread.usual !== null && thread.usual < usualHere,
        )
        .sort((a, b) => a.usual - b.usual)[0];
      if (faster) {
        actions.push({
          kind: 'move_app',
          score: 0.55,
          platform: current.platform,
          to: faster.platform,
          why: `No answer for ${ago(waited)}; they usually answer in ${ago(faster.usual)} on ${faster.platform}.`,
        });
      } else {
        actions.push({
          kind: 'follow_up',
          score: 0.45,
          platform: current.platform,
          why: `Your question from ${ago(waited)} ago has no answer; they usually answer within ${ago(usualHere)}.`,
        });
      }
    }
  }
  return actions.sort((a, b) => b.score - a.score);
}
