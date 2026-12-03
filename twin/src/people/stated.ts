import type { Db } from '../store/db';
import { Records } from '../store/records';

/**
 * A handle someone gave about themselves in a chat with the user: "my ig is @…", "follow me on tiktok @…". Their
 * message is read for this one fact only. It must be said in the first person with the app named beside it, so a
 * handle they mention of someone else's ("my sister is on ig @…", a bare "ig: @…") is not taken for theirs.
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
// "my ig is @x", "my insta: @x", "i'm @x on ig": the app named right beside the first person, so "my sister is on
// ig @x" is not taken for the sender's own
const IS = '\\s*(?:(?:handle|username|name|account|page)\\s+)?(?:is|:|-|=)?\\s*';
const MY_SERVICE = new RegExp(
  `\\bmy\\s+(?:new\\s+|other\\s+|personal\\s+|business\\s+)?${SERVICE}\\b${IS}${HANDLE}`,
  'i',
);
const IM_HANDLE = new RegExp(`\\b(?:i'?m|i am)\\s+${HANDLE}\\s+on\\s+${SERVICE}\\b`, 'i');
const FOLLOW_ME = new RegExp(`\\b(?:follow|add|find|dm|tag)\\s+me\\s+on\\s+${SERVICE}\\b${IS}${HANDLE}`, 'i');
const SERVICE_FIRST = new RegExp(
  `\\b${SERVICE}\\b[^@\\n]{0,12}\\b(?:is|:)?[^@\\n]{0,12}${HANDLE}[^\\n]{0,20}\\b(?:that'?s me|is me|is mine)\\b`,
  'i',
);

export interface Stated {
  platform: string;
  username: string;
}

export function statedHandle(text: string): Stated | null {
  let service: string;
  let handle: string;
  const mine = MY_SERVICE.exec(text) ?? FOLLOW_ME.exec(text) ?? SERVICE_FIRST.exec(text);
  const am = mine ? null : IM_HANDLE.exec(text);
  if (mine) [, service, handle] = mine;
  else if (am) [, handle, service] = am;
  else return null;
  const platform = SERVICES.find(([pattern]) => pattern.test(service))?.[1];
  const username = handle.replace(/[.]+$/, '');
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
    else if (seen.handle.person_id !== person.id) {
      // Joined at once only when the account was merely seen (a followers list): no one had claimed it. Held from
      // someone's card, said by someone else first (a couple's shared account, a forwarded line), put there by the
      // user, or the two in one app side by side: one statement does not make two people one
      const owner = seen.handle.person_id;
      if (seen.handle.how !== 'seen' || sideBySide(db, owner, person.id)) {
        records.ask(person.id, owner, 'same_stated_handle');
      } else if (records.merge(person.id, owner, ['stated'], 'twin') !== null) learned += 1;
    }
  }
  return learned;
}

/** Whether two people each have a chat of their own in one app: then they are two accounts there. */
function sideBySide(db: Db, a: number, b: number): boolean {
  const platforms = (person: number) =>
    db
      .all<{ platform: string }>(
        `SELECT DISTINCT c.platform AS platform FROM conversations c JOIN handles h ON h.id = c.handle_id
          WHERE c.is_group = 0 AND h.person_id = ?`,
        person,
      )
      .map(row => row.platform);
  const first = new Set(platforms(a));
  return platforms(b).some(platform => first.has(platform));
}
