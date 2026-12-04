import type { Db } from '../store/db';
import type { Group } from '../types';
import { ASKS, closes } from './closers';
import { currentOf, nextFrom, threadsOf } from './next';
import type { NextAction } from './next';

/**
 * Who is waiting on the user, across everyone the twin knows: the people whose chat stands on a message of theirs
 * with no answer, or on a promise of the user's that was not kept, with the step it suggests. Counts and a few
 * patterns, like the next-step predictor it is built on; a chat is only as fresh as its last read, so each line
 * carries when that was and the host says so. It leans to leaving someone out: a wrong name here costs more trust
 * than a missing one.
 */

const DAY = 24 * 60 * 60_000;
// A chat quiet for longer than this is not "waiting" any more: it is a chat that ended
export const WAITING_WITHIN_MS = 30 * DAY;
// A plain message (not a question) waits this long at most
const PLAIN_WITHIN_MS = 10 * DAY;
// A promise of the user's older than this is no longer a step to take: the moment passed
const PROMISE_WITHIN_MS = 14 * DAY;
const PEOPLE_MAX = 150;
// The newest messages of each chat are enough to say where it stands and how fast each side answers
const ROWS_MAX = 300;
const INCOMING_MESSAGES = 3;
const INCOMING_CHARS = 1200;
const SCORE_MIN = 0.4;

export interface Waiting {
  person: { id: number; name: string; group: Group };
  // The step with the best case for it
  action: NextAction;
  // What they said last when the step is a reply: what a draft would answer. Empty for the other steps
  incoming: string;
  // When the chat last moved
  at: number;
  // When the twin last read that chat (an export, or a live read); null when it cannot say
  readAt: number | null;
}

export function waitingList(db: Db, options: { limit?: number; now?: number } = {}): Waiting[] {
  const now = options.now ?? db.now();
  const limit = Math.min(Math.max(1, options.limit ?? 20), 100);
  // The people whose one-to-one chats moved lately, never-twin people left out
  const people = db.all<{ id: number; name: string; grp: Group }>(
    `SELECT p.id, p.name, p.grp FROM people p
      JOIN handles h ON h.person_id = p.id
      JOIN conversations c ON c.handle_id = h.id AND c.is_group = 0
     WHERE p.never = 0
       AND (SELECT MAX(m.at) FROM messages m WHERE m.conversation_id = c.id) >= ?
     GROUP BY p.id
     ORDER BY MAX((SELECT MAX(m.at) FROM messages m WHERE m.conversation_id = c.id)) DESC
     LIMIT ?`,
    now - WAITING_WITHIN_MS,
    PEOPLE_MAX,
  );
  const list: Waiting[] = [];
  for (const person of people) {
    const threads = threadsOf(db, person.id, ROWS_MAX).filter(thread => thread.rows.length);
    if (!threads.length) continue;
    const current = currentOf(threads);
    const last = current.rows[current.rows.length - 1];
    // A message with no time on it (a live read that could not date the chat) was stored under the time it was
    // read: how long it has waited cannot be said, and an old chat must not be listed as today's
    if (!last.timed) continue;
    const action = nextFrom(threads, now)[0];
    if (!action || action.score < SCORE_MIN) continue;
    let incoming = '';
    if (action.kind === 'reply') {
      // Their words since the user last wrote, the newest few, each whole
      const said: string[] = [];
      let chars = 0;
      for (let at = current.rows.length - 1; at >= 0 && said.length < INCOMING_MESSAGES; at -= 1) {
        const row = current.rows[at];
        if (row.mine === 1) break;
        const text = row.kind === 'text' ? row.text.trim() : '';
        if (!text) continue;
        // The newest is kept whatever its length (a draft is settled against it); older ones only while they fit
        if (said.length && chars + text.length > INCOMING_CHARS) break;
        said.unshift(text);
        chars += text.length;
      }
      // A photo or a voice note alone cannot be drafted for. Last words that close ("ok, thanks", "bye") end the
      // chat, unless something before them asked: a request with a thank-you after it still stands
      if (!said.length) continue;
      const asked = said.some(text => ASKS.test(text));
      if (closes(said[said.length - 1]) && !said.slice(0, -1).some(text => ASKS.test(text))) continue;
      if (!asked && now - last.at > PLAIN_WITHIN_MS) continue;
      incoming = said.join('\n');
    } else if (action.kind === 'follow_up' && now - last.at > PROMISE_WITHIN_MS) {
      continue;
    }
    list.push({
      person: { id: person.id, name: person.name, group: person.grp },
      action,
      incoming,
      at: last.at,
      readAt: current.readAt,
    });
  }
  // Someone waiting on an answer comes before a step the user owes; then the surer, then the newer
  const first = (each: Waiting) => (each.action.kind === 'reply' ? 0 : 1);
  return list.sort((a, b) => first(a) - first(b) || b.action.score - a.action.score || b.at - a.at).slice(0, limit);
}
