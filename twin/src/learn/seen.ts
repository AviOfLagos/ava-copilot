import type { Candidate } from '../predict/types';
import type { Db } from '../store/db';
import { textHash } from '../store/ingest';
import { dice, sameWords, trigrams } from '../text';
import { messagesOf, TURN_GAP_MS } from '../voice/turns';
import type { MessageRow } from '../voice/turns';
import type { FeedbackKind, Learn } from './feedback';

/**
 * Learning from a draft without the user pressing anything (docs/twin/architecture.md, "Learning from use"). A draft
 * that was offered and never answered for stays open. When the chat is read again, by an export or a live read, and
 * shows what the user wrote next to that same message, the two are compared: the draft's own words are a draft they
 * stood behind, near words are their correction, and other words mean they did not use it. It is never a guess: the
 * message the draft answered must be in the chat, nothing more from the other person may stand between it and the
 * user's reply, and the reply must have been written after the draft was offered. A moment is answered once: only
 * its latest draft is compared, and not at all once the user has said what became of it.
 */

const DAY = 24 * 60 * 60_000;
// A draft waits this long for the chat to show what was sent
export const OPEN_FOR_MS = 14 * DAY;
// Two clocks (this computer's and the phone that stamped the message) may disagree by this much
const SKEW_MS = 2 * 60_000;
// Below this likeness to every candidate the user wrote their own reply
const EDIT_LIKENESS = 0.45;
const REPLY_CHARS = 1200;
const OPEN_MAX = 300;

export interface SeenCounts {
  used: number;
  edited: number;
  // The user wrote something else
  own: number;
}

interface OpenDraft {
  id: number;
  person_id: number;
  incoming: string;
  candidates: string;
  at: number;
}

const lastLine = (text: string) => text.trim().split('\n').pop()?.trim() ?? '';

/** What the user wrote next to the message a draft answered, in one chat; null when the chat does not show it. */
export function sentAfter(rows: MessageRow[], draft: { incoming: string; at: number }): string | null {
  const asked = new Set([textHash(draft.incoming.trim()), textHash(lastLine(draft.incoming))]);
  // The last time they said it, no later than the draft
  let index = -1;
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const row = rows[at];
    if (row.mine === 0 && row.kind === 'text' && row.at <= draft.at + SKEW_MS && asked.has(textHash(row.text))) {
      index = at;
      break;
    }
  }
  if (index < 0) return null;
  const said: MessageRow[] = [];
  for (let at = index + 1; at < rows.length; at += 1) {
    const row = rows[at];
    // Anything more from them, and the user's next words answer that
    if (row.mine === 0) break;
    if (row.kind !== 'text' || !row.text) continue;
    if (said.length && row.at - said[said.length - 1].at > TURN_GAP_MS) break;
    said.push(row);
  }
  // Written before the draft was offered: the draft was made of a moment already past
  if (!said.length || said[0].at < draft.at - SKEW_MS) return null;
  return said
    .map(row => row.text)
    .join('\n')
    .slice(0, REPLY_CHARS);
}

/** What the user did with the candidates, going by what they sent. */
export function fate(candidates: string[], sent: string): FeedbackKind {
  const mine = sameWords(sent);
  if (candidates.some(candidate => sameWords(candidate) === mine)) return 'used';
  const grams = trigrams(sent);
  const likeness = Math.max(0, ...candidates.map(candidate => dice(trigrams(candidate), grams)));
  return likeness >= EDIT_LIKENESS ? 'edited' : 'rejected';
}

export class Seen {
  constructor(
    private readonly db: Db,
    private readonly learn: Learn,
  ) {}

  /** Settles the open drafts (of one person, or of everyone) that the chats now answer. */
  run(personId?: number): SeenCounts {
    const counts: SeenCounts = { used: 0, edited: 0, own: 0 };
    const open = this.db.all<OpenDraft>(
      `SELECT d.id, d.person_id, d.incoming, d.candidates, d.at FROM drafts d JOIN people p ON p.id = d.person_id
        WHERE p.never = 0 AND d.incoming != '' AND d.candidates != '[]' AND d.at >= ?
          -- One answer per moment: not a draft that a later one replaced, nor one whose moment the user has
          -- answered for since (on this draft or another for the same message)
          AND NOT EXISTS (
            SELECT 1 FROM drafts n WHERE n.person_id = d.person_id AND n.incoming = d.incoming AND n.id > d.id)
          AND NOT EXISTS (
            SELECT 1 FROM feedback f JOIN drafts o ON o.id = f.draft_id
             WHERE o.person_id = d.person_id AND o.incoming = d.incoming AND f.at >= d.at)
          ${personId === undefined ? '' : 'AND d.person_id = ?'}
        ORDER BY d.id DESC LIMIT ?`,
      this.db.now() - OPEN_FOR_MS,
      ...(personId === undefined ? [] : [personId]),
      OPEN_MAX,
    );
    const chats = new Map<number, MessageRow[][]>();
    const chatsOf = (person: number) => {
      let rows = chats.get(person);
      if (!rows) {
        rows = this.db
          .all<{ id: number }>(
            `SELECT c.id FROM conversations c JOIN handles h ON h.id = c.handle_id
              WHERE h.person_id = ? AND c.is_group = 0`,
            person,
          )
          .map(chat => messagesOf(this.db, chat.id));
        chats.set(person, rows);
      }
      return rows;
    };
    for (const draft of open.reverse()) {
      let offered: string[] = [];
      try {
        offered = (JSON.parse(draft.candidates) as Candidate[]).map(candidate => candidate.text).filter(Boolean);
      } catch {
        offered = [];
      }
      if (!offered.length) continue;
      const sent = chatsOf(draft.person_id)
        .map(rows => sentAfter(rows, draft))
        .find((found): found is string => found !== null);
      if (!sent) continue;
      const kind = fate(offered, sent);
      this.learn.feedback(draft.id, { kind, final: sent }, 'seen');
      if (kind === 'used') counts.used += 1;
      else if (kind === 'edited') counts.edited += 1;
      else counts.own += 1;
    }
    return counts;
  }
}
