import type { Db } from '../store/db';
import { Records } from '../store/records';

/**
 * A handle someone gave about themselves in a chat with the user: "my ig is @…", "follow me on tiktok @…". Their
 * message is read for this one fact only. It must be said in the first person, or be nothing but the app and the
 * handle, so a handle they mention of someone else's is not taken for theirs.
 */

const SERVICES: [RegExp, string][] = [
  [/^(?:ig|insta|instagram)$/i, 'instagram'],
  [/^(?:snap|snapchat)$/i, 'snapchat'],
  [/^(?:twitter|x)$/i, 'x'],
  [/^tiktok$/i, 'tiktok'],
  [/^(?:telegram|tg)$/i, 'telegram'],
];
const SERVICE = '(ig|insta|instagram|snap|snapchat|twitter|tiktok|telegram|tg)';
const HANDLE = '@([A-Za-z0-9._]{2,30})';
const FIRST_PERSON = new RegExp(
  `\\b(?:my|me|mine|i'?m|i am)\\b[^@\\n]{0,40}\\b${SERVICE}\\b[^@\\n]{0,24}${HANDLE}`,
  'i',
);
const SERVICE_FIRST = new RegExp(
  `\\b${SERVICE}\\b[^@\\n]{0,12}\\b(?:is|:)?[^@\\n]{0,12}${HANDLE}[^\\n]{0,20}\\b(?:that'?s me|is me|is mine)\\b`,
  'i',
);
const ALONE = new RegExp(`^\\s*${SERVICE}\\s*[:\\-–]?\\s*${HANDLE}\\s*$`, 'i');

export interface Stated {
  platform: string;
  username: string;
}

export function statedHandle(text: string): Stated | null {
  const match = FIRST_PERSON.exec(text) ?? SERVICE_FIRST.exec(text) ?? ALONE.exec(text);
  if (!match) return null;
  const platform = SERVICES.find(([pattern]) => pattern.test(match[1]))?.[1];
  const username = match[2].replace(/[.]+$/, '');
  return platform && username.length >= 2 ? { platform, username } : null;
}

/** Reads the other person's messages of one-to-one chats for handles they stated, and puts each on that person. */
export function learnStated(db: Db, sourceId?: number): number {
  const records = new Records(db);
  const rows = db.all<{ text: string; person_id: number; source_id: number }>(
    `SELECT m.text, h.person_id, m.source_id
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       JOIN handles h ON h.id = c.handle_id
      WHERE m.mine = 0 AND m.kind = 'text' AND c.is_group = 0 AND m.text LIKE '%@%'
        ${sourceId === undefined ? '' : 'AND m.source_id = ?'}`,
    ...(sourceId === undefined ? [] : [sourceId]),
  );
  let learned = 0;
  const dialCode = db.settings().dialCode;
  for (const row of rows) {
    const stated = statedHandle(row.text);
    if (!stated) continue;
    const person = records.person(row.person_id);
    if (!person) continue;
    const seen = records.see(
      {
        platform: stated.platform,
        kind: 'username',
        value: stated.username,
        display: `@${stated.username}`,
        how: 'stated',
      },
      row.source_id,
      dialCode,
      person.id,
    );
    if (!seen) continue;
    // Known before from a list of followers: now the person has said it is theirs
    if (seen.handle.how === 'seen') db.run("UPDATE handles SET how = 'stated' WHERE id = ?", seen.handle.id);
    if (seen.added) learned += 1;
    else if (
      seen.handle.person_id !== person.id &&
      records.merge(person.id, seen.handle.person_id, ['stated'], 'twin') !== null
    ) {
      learned += 1;
    }
  }
  return learned;
}
