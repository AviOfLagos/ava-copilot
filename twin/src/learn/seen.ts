import type { Candidate } from '../predict/types';
import type { Db } from '../store/db';
import { textHash } from '../store/ingest';
import { dice, sameWords, trigrams } from '../text';
import type { MessageKind } from '../types';
import { ANSWER_WINDOW_MS, TURN_GAP_MS } from '../voice/turns';
import type { FeedbackKind, Learn } from './feedback';

/**
 * Learning from a draft without the user pressing anything (docs/twin/architecture.md, "Learning from use"). A draft
 * that was offered and never answered for stays open. When the chat is read again, by an export or a live read, and
 * that read shows what the user wrote next to the message the draft answered, the two are compared: the draft's own
 * words are a draft they stood behind, near words are their correction, and other words mean they did not use it.
 *
 * It is never a guess, and the rule that keeps it so is that a draft is settled inside one read. What the twin has
 * stored of a chat can have holes (two live reads days apart, with whatever was said between them never seen), so
 * two stored messages standing next to each other proves nothing. One read is a stretch of the chat as it is: the
 * message the draft answered must be in it, the user's reply must follow with nothing from the other person and
 * nothing the read left out in between, and the reply must have been written after the draft was offered. A read
 * without times says less, so it is held to more: the twin must have had their message when it kept the draft, must
 * first have seen the reply after, and settles nothing when their words are in the read twice. A moment is answered
 * once: only its latest draft is compared, and not at all once the user has said what became of it.
 */

const DAY = 24 * 60 * 60_000;
// A draft waits this long for the chat to show what was sent
export const OPEN_FOR_MS = 14 * DAY;
// Two clocks (this computer's, and the phone's that stamped a message to the minute) may disagree by this much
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

/** One line of a read, in the order the chat has them. */
export interface ReadLine {
  mine: boolean;
  text: string;
  kind: MessageKind;
  // null when the read gave no time
  at: number | null;
  // Something the read could not hand over (a photo or a voice note whose sender it could not name) stood before
  // this line
  gap?: boolean;
}

interface OpenDraft {
  id: number;
  incoming: string;
  candidates: string;
  at: number;
}

/** When a message of one side was stored, for a read without times. */
type StoredAt = (text: string, mine: boolean) => { at: number; timed: number } | null;

const lastLine = (text: string) => text.trim().split('\n').pop()?.trim() ?? '';

/** What the user wrote next to the message a draft answered, in one read; null when the read does not show it. */
export function sentAfter(
  lines: readonly ReadLine[],
  draft: { incoming: string; at: number },
  storedAt: StoredAt,
): string | null {
  const asked = new Set([textHash(draft.incoming.trim()), textHash(lastLine(draft.incoming))]);
  // The last time they said it, no later than the draft
  let index = -1;
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const line = lines[at];
    if (line.mine || line.kind !== 'text' || !asked.has(textHash(line.text))) continue;
    if (line.at !== null && line.at > draft.at + SKEW_MS) continue;
    index = at;
    break;
  }
  if (index < 0) return null;
  const theirs = lines[index];
  // Said more than once in a read without times: which of them the draft answered cannot be told
  if (theirs.at === null) {
    const times = lines.filter(line => !line.mine && line.kind === 'text' && asked.has(textHash(line.text))).length;
    if (times > 1) return null;
  }
  const said: ReadLine[] = [];
  for (let at = index + 1; at < lines.length; at += 1) {
    const line = lines[at];
    // Anything more from them, or anything the read left out, and the user's next words may answer that
    if (!line.mine || line.gap) break;
    if (line.kind !== 'text' || !line.text.trim()) continue;
    const before = said[said.length - 1];
    if (before && before.at !== null && line.at !== null && line.at - before.at > TURN_GAP_MS) break;
    said.push(line);
  }
  const first = said[0];
  if (!first) return null;
  if (first.at !== null) {
    // Written before the draft was offered: the draft was made of a moment already past
    if (first.at < draft.at - SKEW_MS) return null;
    // Long after their message it is a new start, not an answer
    if (theirs.at !== null && first.at - theirs.at > ANSWER_WINDOW_MS) return null;
  } else {
    // No time on the page: the reply is after the draft only if the twin first saw it after the draft, by the one
    // clock that stamped both. Words it had already seen from the user prove nothing
    const stored = storedAt(first.text, true);
    if (!stored) return null;
    if (stored.timed ? stored.at < draft.at - SKEW_MS : stored.at <= draft.at) return null;
    // And it had their message by then: a stretch of chat first read after the draft may all be older than it
    const had = storedAt(theirs.text, false);
    if (!had || (had.timed ? had.at > draft.at + SKEW_MS : had.at > draft.at)) return null;
  }
  return said
    .map(line => line.text.trim())
    .join('\n')
    .slice(0, REPLY_CHARS);
}

/** What the user did with the candidates, going by what they sent. */
export function fate(candidates: string[], sent: string): FeedbackKind {
  const mine = sameWords(sent);
  // With no words to compare (an emoji, a "?"), only the very same text is the same
  const same = (candidate: string) =>
    mine ? sameWords(candidate) === mine : !sameWords(candidate) && candidate.trim() === sent.trim();
  if (candidates.some(same)) return 'used';
  if (!mine) return 'rejected';
  const grams = trigrams(sent);
  const likeness = Math.max(0, ...candidates.map(candidate => dice(trigrams(candidate), grams)));
  return likeness >= EDIT_LIKENESS ? 'edited' : 'rejected';
}

export class Seen {
  constructor(
    private readonly db: Db,
    private readonly learn: Learn,
  ) {}

  /** Whether any draft is waiting for a chat to show what became of it. */
  waiting(): boolean {
    return Boolean(
      this.db.get<{ id: number }>(
        "SELECT id FROM drafts WHERE person_id IS NOT NULL AND incoming != '' AND candidates != '[]' AND at >= ? LIMIT 1",
        this.db.now() - OPEN_FOR_MS,
      ),
    );
  }

  /**
   * Settles, from one read of one chat, the open drafts of the person in it. `sourceId` is where the read came
   * from: what is learned here goes when that source is removed.
   */
  read(conversationId: number, lines: readonly ReadLine[], sourceId: number): SeenCounts {
    const counts: SeenCounts = { used: 0, edited: 0, own: 0 };
    if (!lines.some(line => line.mine)) return counts;
    const chat = this.db.get<{ person: number; never: number }>(
      `SELECT h.person_id AS person, p.never FROM conversations c
         JOIN handles h ON h.id = c.handle_id JOIN people p ON p.id = h.person_id
        WHERE c.id = ? AND c.is_group = 0`,
      conversationId,
    );
    if (!chat || chat.never) return counts;
    const open = this.db.all<OpenDraft>(
      `SELECT d.id, d.incoming, d.candidates, d.at FROM drafts d
        WHERE d.person_id = ? AND d.incoming != '' AND d.candidates != '[]' AND d.at >= ?
          -- One answer per moment: not a draft that a later one replaced, nor one whose moment the user has
          -- answered for since (on this draft or another for the same message)
          AND NOT EXISTS (
            SELECT 1 FROM drafts n WHERE n.person_id = d.person_id AND n.incoming = d.incoming
               AND (n.at > d.at OR (n.at = d.at AND n.id > d.id)))
          AND NOT EXISTS (
            SELECT 1 FROM feedback f JOIN drafts o ON o.id = f.draft_id
             WHERE o.person_id = d.person_id AND o.incoming = d.incoming AND f.at >= d.at)
        ORDER BY d.id DESC LIMIT ?`,
      chat.person,
      this.db.now() - OPEN_FOR_MS,
      OPEN_MAX,
    );
    if (!open.length) return counts;
    // The user's words: when they were last stored. The other person's: when they were first
    const storedAt: StoredAt = (text, mine) =>
      this.db.get<{ at: number; timed: number }>(
        `SELECT at, timed FROM messages WHERE conversation_id = ? AND mine = ? AND hash = ?
          ORDER BY at ${mine ? 'DESC' : 'ASC'} LIMIT 1`,
        conversationId,
        mine ? 1 : 0,
        textHash(text),
      ) ?? null;
    for (const draft of open.reverse()) {
      let offered: string[] = [];
      try {
        offered = (JSON.parse(draft.candidates) as Candidate[]).map(candidate => candidate.text).filter(Boolean);
      } catch {
        offered = [];
      }
      if (!offered.length) continue;
      const sent = sentAfter(lines, draft, storedAt);
      if (!sent) continue;
      const kind = fate(offered, sent);
      this.learn.feedback(draft.id, { kind, final: sent }, { how: 'seen', sourceId });
      if (kind === 'used') counts.used += 1;
      else if (kind === 'edited') counts.edited += 1;
      else counts.own += 1;
    }
    return counts;
  }
}
