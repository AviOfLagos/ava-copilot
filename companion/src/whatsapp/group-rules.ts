/**
 * The rules for Ava in a WhatsApp group, as plain functions: when a message asks her, when a group's quiet hours
 * hold, which group he means by a name, and which workspace a group's name suggests. No model, no state.
 */

// Her name, said as a word ("Ava, …", "hey ava", "@Ava"), never inside another one (Java, lava, Avalanche)
const NAME = /(?:^|[^\p{L}\p{N}_])@?ava(?![\p{L}\p{N}_])/iu;

export type AskedBy = 'mention' | 'name' | 'reply';

export interface GroupMessageFacts {
  text: string;
  // The ids WhatsApp says the message @mentions (phone ids or @lid ones)
  mentions: string[];
  quotedId: string | null;
}

export interface AvaInGroup {
  // Her ids in WhatsApp: the phone one and the @lid one
  ids: ReadonlySet<string>;
  // On his own account an @mention of the account is a mention of him, never of her
  ownAccount: boolean;
  // Her own messages in this group, by id
  own: readonly string[];
}

const digitsOf = (id: string) => /^(\d{5,20})(?::\d+)?@(?:c\.us|s\.whatsapp\.net|lid)$/.exec(id)?.[1] ?? null;

/** How a message asks Ava, or null when it does not: an @mention of her (by phone or @lid id), her name, a reply. */
export function askedBy(message: GroupMessageFacts, ava: AvaInGroup): AskedBy | null {
  if (message.quotedId !== null && ava.own.includes(message.quotedId)) return 'reply';
  if (!ava.ownAccount) {
    if (message.mentions.some(id => ava.ids.has(id))) return 'mention';
    // Some clients send the "@424242" in the words without the list: matched by the digits of one of her ids
    const mine = new Set([...ava.ids].map(digitsOf).filter((digits): digits is string => Boolean(digits)));
    for (const match of message.text.matchAll(/@(\d{5,20})\b/g)) if (mine.has(match[1])) return 'mention';
  }
  return NAME.test(message.text) ? 'name' : null;
}

const minutesOf = (clock: string | null) => {
  const match = clock ? /^(\d{2}):(\d{2})$/.exec(clock) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** Whether `at` (this Mac's clock) falls in the quiet hours; a window may run past midnight. None set: never. */
export function inQuietHours(at: number, start: string | null, end: string | null): boolean {
  const from = minutesOf(start);
  const to = minutesOf(end);
  if (from === null || to === null || from === to) return false;
  const date = new Date(at);
  const now = date.getHours() * 60 + date.getMinutes();
  return from < to ? now >= from && now < to : now >= from || now < to;
}

const plain = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
// "the Solar team group" → "solar team": the words people put around a group's name
const FILLER = new Set(['the', 'a', 'my', 'our', 'group', 'chat', 'whatsapp', 'gc']);
const wordsOf = (text: string) =>
  plain(text)
    .split(' ')
    .filter(word => word && !FILLER.has(word));

/**
 * The groups a name he said may mean, best first: the exact name, then every word of his in the name, then most of
 * them. Nothing for words that match no group.
 */
export function findByName<G extends { name: string }>(groups: readonly G[], query: string): G[] {
  const wanted = wordsOf(query);
  if (!wanted.length) return [];
  const scored = groups
    .map(group => {
      const have = wordsOf(group.name);
      if (have.join(' ') === wanted.join(' ')) return { group, score: 3 };
      const hits = wanted.filter(word => have.some(name => name === word || name.startsWith(word))).length;
      if (hits === wanted.length) return { group, score: 2 + hits / (have.length + 1) / 10 };
      if (hits && hits / wanted.length >= 0.5) return { group, score: hits / wanted.length };
      return { group, score: 0 };
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.map(item => item.group);
}

export interface WorkspaceHint {
  id: string;
  name: string;
  keywords?: readonly string[];
}

/**
 * The workspace a group's name points to, or null: its name, or one of its keywords, said in the group's name as
 * whole words. Only a suggestion: a group is in General until he confirms it.
 */
export function guessWorkspace(groupName: string, workspaces: readonly WorkspaceHint[]): string | null {
  const name = ` ${plain(groupName)} `;
  const matches = workspaces.filter(workspace =>
    [workspace.name, ...(workspace.keywords ?? [])]
      .map(plain)
      .some(word => word.length >= 3 && name.includes(` ${word} `)),
  );
  // Two workspaces in one name: no guess
  return matches.length === 1 ? matches[0].id : null;
}
