import { nameKey } from '../text';

/**
 * Whose export this is, for the apps that hand over chats without saying which participant is the user (Meta's).
 * A wrong answer stores someone else's words as the user's own, so it answers only when the export itself settles
 * it, and otherwise says it cannot tell:
 *
 * 1. the export's own profile file names its owner, and that name is in the chats;
 * 2. else, with three chats or more, the one name that is in every one of them (two chats are not enough: the same
 *    friend can be in both);
 * 3. else, the one name the user gave (or an earlier export taught) that is in these chats. When several of their
 *    names are here, the one in more chats than any other.
 */
export interface Owner {
  // The owner as the export spells it
  name: string;
  // Learned from this export, and not from a name the twin already had
  learned: boolean;
  isMe(name: string): boolean;
}

export function exportOwner(
  threads: readonly { participants: readonly string[]; senders: readonly string[] }[],
  myNames: readonly string[],
  stated: string,
): Owner | null {
  const seenIn = new Map<string, { name: string; count: number }>();
  for (const thread of threads) {
    const here = new Map<string, string>();
    for (const name of [...thread.participants, ...thread.senders]) {
      const key = nameKey(name);
      if (key && !here.has(key)) here.set(key, name);
    }
    for (const [key, name] of here) {
      const known = seenIn.get(key);
      if (known) known.count += 1;
      else seenIn.set(key, { name, count: 1 });
    }
  }
  const owner = (key: string, learned: boolean): Owner => ({
    name: seenIn.get(key)!.name,
    learned,
    isMe: name => nameKey(name) === key,
  });
  const statedKey = nameKey(stated);
  if (statedKey && seenIn.has(statedKey)) return owner(statedKey, true);
  const everywhere = [...seenIn].filter(([, each]) => each.count === threads.length).map(([key]) => key);
  if (threads.length >= 3 && everywhere.length === 1) return owner(everywhere[0], true);
  const mine = [...new Set(myNames.map(nameKey))]
    .filter(key => key && seenIn.has(key))
    .sort((a, b) => seenIn.get(b)!.count - seenIn.get(a)!.count);
  if (mine.length === 1) return owner(mine[0], false);
  if (mine.length > 1 && seenIn.get(mine[0])!.count > seenIn.get(mine[1])!.count) return owner(mine[0], false);
  return null;
}

/**
 * Whether one chat can be split into the user's side and the rest: the user is in it, once. A chat they are not
 * named in, or one where someone else carries their name, is left out rather than guessed at.
 */
export function splits(thread: { participants: readonly string[]; senders: readonly string[] }, owner: Owner): boolean {
  const named = thread.participants.filter(owner.isMe).length;
  return named === 1 || (named === 0 && thread.senders.some(owner.isMe));
}
