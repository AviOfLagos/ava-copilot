import type { Db } from '../store/db';
import type { OwnMessage } from './card';

/**
 * A chat as turns: messages one side sent close together are one turn. Pairs (what they said, what the user
 * answered) and the user's own messages with their place in the chat are both read off the turns.
 */

export const TURN_GAP_MS = 10 * 60_000;
// A pair is an answer only when it came within this long
export const ANSWER_WINDOW_MS = 24 * 60 * 60_000;
// Silence this long makes the next message a fresh start: where a greeting goes, and before it a sign-off
export const SILENCE_MS = 6 * 60 * 60_000;
const INCOMING_MESSAGES = 3;
const INCOMING_CHARS = 600;
const REPLY_CHARS = 1200;

export interface MessageRow {
  id: number;
  conversation_id: number;
  mine: number;
  at: number;
  timed: number;
  text: string;
  kind: string;
}

export interface Turn {
  mine: boolean;
  messages: MessageRow[];
}

export function turnsOf(rows: MessageRow[]): Turn[] {
  const turns: Turn[] = [];
  for (const row of rows) {
    const last = turns[turns.length - 1];
    const previous = last?.messages[last.messages.length - 1];
    if (last && last.mine === (row.mine === 1) && previous && row.at - previous.at <= TURN_GAP_MS)
      last.messages.push(row);
    else turns.push({ mine: row.mine === 1, messages: [row] });
  }
  return turns;
}

export interface DerivedPair {
  key: string;
  conversationId: number;
  incoming: string;
  reply: string;
  at: number;
  delayMs: number | null;
}

const textsOf = (turn: Turn) => turn.messages.filter(message => message.kind === 'text' && message.text);

/** The user's answers in one chat with one other person, oldest first. */
export function pairsOf(conversationId: number, turns: Turn[]): DerivedPair[] {
  const pairs: DerivedPair[] = [];
  for (let index = 1; index < turns.length; index += 1) {
    const mine = turns[index];
    const theirs = turns[index - 1];
    if (!mine.mine || theirs.mine) continue;
    const said = textsOf(theirs);
    const answered = textsOf(mine);
    if (!said.length || !answered.length) continue;
    const lastTheirs = theirs.messages[theirs.messages.length - 1];
    const first = mine.messages[0];
    const bothTimed = lastTheirs.timed === 1 && first.timed === 1;
    if (bothTimed && first.at - lastTheirs.at > ANSWER_WINDOW_MS) continue;
    pairs.push({
      key: `h|${conversationId}|${answered[0].id}`,
      conversationId,
      incoming: said
        .slice(-INCOMING_MESSAGES)
        .map(message => message.text)
        .join('\n')
        .slice(-INCOMING_CHARS),
      reply: answered
        .map(message => message.text)
        .join('\n')
        .slice(0, REPLY_CHARS),
      at: first.at,
      delayMs: bothTimed ? Math.max(0, first.at - lastTheirs.at) : null,
    });
  }
  return pairs;
}

/** The user's own text messages of a chat, each with where it sits: what the card counts. */
export function ownMessagesOf(turns: Turn[]): OwnMessage[] {
  const own: OwnMessage[] = [];
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (!turn.mine) continue;
    const before = index > 0 ? turns[index - 1].messages[turns[index - 1].messages.length - 1] : null;
    const after = index + 1 < turns.length ? turns[index + 1].messages[0] : null;
    const first = turn.messages[0];
    const last = turn.messages[turn.messages.length - 1];
    const texts = textsOf(turn);
    texts.forEach((message, position) => {
      const opensTurn = position === 0;
      own.push({
        text: message.text,
        opens: opensTurn && (!before || first.at - before.at >= SILENCE_MS),
        closes: position === texts.length - 1 && (!after || after.at - last.at >= SILENCE_MS),
        turnStart: opensTurn,
        delayMs:
          opensTurn &&
          before &&
          before.mine === 0 &&
          before.timed === 1 &&
          first.timed === 1 &&
          first.at - before.at <= ANSWER_WINDOW_MS
            ? first.at - before.at
            : null,
      });
    });
  }
  return own;
}

export interface ChatRow {
  id: number;
  is_group: number;
  person_id: number | null;
  never: number | null;
}

/** Every chat with whom it is with (null for a group), people on the never-twin list marked. */
export function chats(db: Db, conversationId?: number): ChatRow[] {
  return db.all<ChatRow>(
    `SELECT c.id, c.is_group, h.person_id, p.never
       FROM conversations c
       LEFT JOIN handles h ON h.id = c.handle_id
       LEFT JOIN people p ON p.id = h.person_id
      ${conversationId === undefined ? '' : 'WHERE c.id = ?'}
      ORDER BY c.id`,
    ...(conversationId === undefined ? [] : [conversationId]),
  );
}

export function messagesOf(db: Db, conversationId: number): MessageRow[] {
  return db.all<MessageRow>(
    'SELECT id, conversation_id, mine, at, timed, text, kind FROM messages WHERE conversation_id = ? ORDER BY at, id',
    conversationId,
  );
}

/**
 * The reply index's history pairs, brought in line with the messages (all chats, or one). A pair keeps its row
 * across rebuilds, because quiz rounds point at it. Pairs the user's corrections made are not touched.
 */
export function syncPairs(db: Db, conversationId?: number): number {
  let written = 0;
  db.tx(() => {
    const keep = new Set<string>();
    for (const chat of chats(db, conversationId)) {
      if (chat.is_group || chat.person_id === null || chat.never) continue;
      for (const pair of pairsOf(chat.id, turnsOf(messagesOf(db, chat.id)))) {
        keep.add(pair.key);
        db.run(
          `INSERT INTO pairs (conversation_id, person_id, incoming, reply, at, delay_ms, weight, origin, key)
           VALUES (?, ?, ?, ?, ?, ?, 1, 'history', ?)
           ON CONFLICT(key) DO UPDATE SET person_id = excluded.person_id, incoming = excluded.incoming,
             reply = excluded.reply, at = excluded.at, delay_ms = excluded.delay_ms`,
          pair.conversationId,
          chat.person_id,
          pair.incoming,
          pair.reply,
          pair.at,
          pair.delayMs,
          pair.key,
        );
        written += 1;
      }
    }
    const existing = db.all<{ id: number; key: string }>(
      `SELECT id, key FROM pairs WHERE origin = 'history' ${conversationId === undefined ? '' : 'AND conversation_id = ?'}`,
      ...(conversationId === undefined ? [] : [conversationId]),
    );
    for (const row of existing) if (!keep.has(row.key)) db.run('DELETE FROM pairs WHERE id = ?', row.id);
  });
  db.touch('pairs');
  return written;
}
