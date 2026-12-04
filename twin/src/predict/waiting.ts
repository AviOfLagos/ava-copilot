import type { Db } from '../store/db';
import type { Group } from '../types';
import { currentOf, nextFrom, threadsOf } from './next';
import type { NextAction } from './next';

/**
 * Who is waiting on the user, across everyone the twin knows: the people whose chat stands on a message of theirs
 * with no answer, or on a promise of the user's that was not kept, with the step it suggests. Counts and a few
 * patterns, like the next-step predictor it is built on; a chat is only as fresh as its last read, so each line
 * carries when that was and the host says so.
 */

const DAY = 24 * 60 * 60_000;
// A chat quiet for longer than this is not "waiting" any more: it is a chat that ended
export const WAITING_WITHIN_MS = 30 * DAY;
// A plain message (not a question) waits this long at most
const PLAIN_WITHIN_MS = 10 * DAY;
const PEOPLE_MAX = 150;
const INCOMING_MESSAGES = 3;
const INCOMING_CHARS = 600;
const SCORE_MIN = 0.4;

// Last words that expect no answer: thanks, a laugh, a sign-off, one or a few of them together ("ok thanks")
const CLOSER = new RegExp(
  `^(?:(?:${[
    'ok(?:ay)?',
    'k+',
    'alright',
    'all right',
    'thanks?(?: you)?(?: so much| a lot)?',
    'thank you',
    'tnx',
    'thx',
    'ty',
    'lol+',
    'lmao+',
    'haha+',
    'hehe+',
    'noted',
    'sure',
    'cool',
    'great',
    'nice',
    'perfect',
    'good ?night',
    'gn',
    'bye+',
    'see you(?: then| later| soon)?',
    'later',
    'amen',
    'yes',
    'yeah',
    'yep',
    'no wahala',
    'no problem',
    'nope',
    'no',
    'np',
    'welcome',
    "you(?:'|’)?re welcome",
    'safe',
    'take care',
    'god bless(?: you)?',
  ].join('|')})(?: o+| sir| ma| bro| dear)?(?:[\\s,.!]+|$))+$`,
  'i',
);
const WORDLESS = /^[^\p{L}\p{N}]*$/u;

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

/** Whether a last message reads as the end of a conversation rather than something to answer. */
export function closes(text: string): boolean {
  const said = text.trim();
  return !said.includes('?') && (WORDLESS.test(said) || CLOSER.test(said));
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
    const threads = threadsOf(db, person.id).filter(thread => thread.rows.length);
    if (!threads.length) continue;
    const action = nextFrom(threads, now)[0];
    if (!action || action.score < SCORE_MIN) continue;
    const current = currentOf(threads);
    const last = current.rows[current.rows.length - 1];
    let incoming = '';
    if (action.kind === 'reply') {
      // Their words since the user last wrote, the newest few
      const said: string[] = [];
      for (let at = current.rows.length - 1; at >= 0 && said.length < INCOMING_MESSAGES; at -= 1) {
        const row = current.rows[at];
        if (row.mine === 1) break;
        if (row.kind === 'text' && row.text.trim()) said.unshift(row.text.trim());
      }
      // A photo or a voice note alone cannot be drafted for, and "ok, thanks" asks for nothing
      if (!said.length || closes(said[said.length - 1])) continue;
      const asked = said.some(text => text.includes('?'));
      if (!asked && now - last.at > PLAIN_WITHIN_MS) continue;
      incoming = said.join('\n').slice(-INCOMING_CHARS);
    }
    list.push({
      person: { id: person.id, name: person.name, group: person.grp },
      action,
      incoming,
      at: last.at,
      readAt: current.readAt,
    });
  }
  return list.sort((a, b) => b.action.score - a.action.score || b.at - a.at).slice(0, limit);
}
