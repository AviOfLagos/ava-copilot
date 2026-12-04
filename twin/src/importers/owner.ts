import { nameKey } from '../text';
import { TwinError } from '../types';

/**
 * Whose export this is, for the apps that hand over chats without saying which participant is the user (Meta's).
 * A wrong answer stores someone else's words as the user's own, so it answers only when the export itself settles
 * it, and otherwise says it cannot tell:
 *
 * 1. The export's own profile file names its owner, and that name is in the chats.
 * 2. Else a name the twin already has for the user (they gave it, or an earlier export taught it) that is in these
 *    chats, provided the chats do not speak against it: no other name is in more of them. A name of the user's on
 *    another app can be a friend's name here, and then the friend is in one chat while someone else is in all.
 * 3. Else, with three chats or more, the one name that is in every chat, when no other name is in all but one of
 *    them. Two chats are not enough (the same friend can be in both), and a friend who is in every chat while the
 *    user left one would otherwise be taken for the owner.
 */
export interface Owner {
  // The owner as the export spells it
  name: string;
  // Learned from this export, and not from a name the twin already had
  learned: boolean;
  isMe(name: string): boolean;
}

interface Chat {
  participants: readonly string[];
  senders: readonly string[];
}

/** The owner, or why not: 'unknown' (no name to go by) or 'conflict' (a known name, and the chats speak against it). */
export function exportOwner(
  threads: readonly Chat[],
  myNames: readonly string[],
  stated: string,
): Owner | 'unknown' | 'conflict' {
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
  const count = (key: string) => seenIn.get(key)!.count;
  const statedKey = nameKey(stated);
  if (statedKey && seenIn.has(statedKey)) return owner(statedKey, true);

  const mine = [...new Set(myNames.map(nameKey))]
    .filter(key => key && seenIn.has(key))
    .sort((a, b) => count(b) - count(a));
  if (mine.length) {
    // Two of the user's names in as many chats each: which one is them here cannot be said
    if (mine.length > 1 && count(mine[0]) === count(mine[1])) return 'conflict';
    const others = [...seenIn.keys()].filter(key => !mine.includes(key));
    return others.some(key => count(key) > count(mine[0])) ? 'conflict' : owner(mine[0], false);
  }

  const total = threads.length;
  const everywhere = [...seenIn.keys()].filter(key => count(key) === total);
  const nearly = [...seenIn.keys()].filter(key => count(key) === total - 1);
  return total >= 3 && everywhere.length === 1 && !nearly.length ? owner(everywhere[0], true) : 'unknown';
}

/** The owner of an app's export, or the error that says what the user can do about it. */
export function ownerOrThrow(found: Owner | 'unknown' | 'conflict', app: string, profile: string): Owner {
  if (found === 'unknown') {
    throw new TwinError(
      'needs_name',
      `Ava could not tell which side of these chats is you. Add your name as ${app} shows it, then import again.`,
    );
  }
  if (found === 'conflict') {
    throw new TwinError(
      'unreadable',
      `Ava could not tell which side of these chats is you: a name it has for you is in fewer of them than someone else’s. Ask ${app} for the export again with ${profile} included, then import it.`,
    );
  }
  return found;
}

/**
 * Whether one chat can be split into the user's side and the rest: the user is in it, once. A chat they are not
 * named in, or one where someone else carries their name, is left out rather than guessed at.
 */
export function splits(thread: Chat, owner: Owner): boolean {
  const named = thread.participants.filter(owner.isMe).length;
  return named === 1 || (named === 0 && thread.senders.some(owner.isMe));
}
