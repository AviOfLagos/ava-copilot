import type { AudienceAccount, AudienceLogEntry } from '@extension/storage';

/**
 * What the app shows under Insight: who was reached, follow-backs and mutuals by week, and the topics the circle
 * writes about, each with a content idea. Counts from the log and the accounts only; a number not read yet is null,
 * never 0.
 */

const WEEK_MS = 7 * 24 * 60 * 60_000;

export interface AudienceInsight {
  reached: number;
  follows: number;
  likes: number;
  replies: number;
  // Of the people followed whose profile was read again: how many follow back. null when none was read yet
  followBacks: number | null;
  checked: number;
  // Followed and following back, this week and the week before
  mutualsThisWeek: number | null;
  mutualsLastWeek: number | null;
  topics: { topic: string; people: number; idea: string }[];
}

// Words that say nothing about a topic
const STOP = new Set(
  (
    'the a an and or but if of to in on at for with from by about as is are was were be been it its this that these those ' +
    'i you he she we they me my our your their them his her what which who whom how why when where not no yes so just ' +
    'than then there here have has had do does did will would can could should may might must very really more most ' +
    'all any some one two new get got make made like know think going want need good great today time people thing things ' +
    'amp https http www com rt via im ive dont cant its thats'
  ).split(' '),
);

/** The words of a post worth counting as topics: hashtags and longer plain words, lower-case. */
export function topicWords(text: string): string[] {
  const words = new Set<string>();
  for (const tag of text.match(/#[\p{L}\p{N}_]{3,40}/gu) ?? []) words.add(tag.slice(1).toLowerCase());
  for (const word of text.toLowerCase().match(/[\p{L}][\p{L}\p{N}-]{3,30}/gu) ?? []) {
    if (!STOP.has(word) && !/^https?/.test(word)) words.add(word);
  }
  return [...words].slice(0, 40);
}

export function buildInsight(
  accounts: readonly AudienceAccount[],
  log: readonly AudienceLogEntry[],
  now: number,
  topicsMax = 8,
): AudienceInsight {
  const done = log.filter(entry => entry.ok);
  const count = (kind: AudienceLogEntry['kind']) => done.filter(entry => entry.kind === kind).length;
  const engaged = accounts.filter(account => account.engagedAt !== null);
  const followed = new Set(
    done.filter(entry => entry.kind === 'follow').map(entry => `${entry.platform}:${entry.handle}`),
  );
  const checked = accounts.filter(account => followed.has(account.key) && account.followsBack !== null);
  const mutualIn = (from: number, to: number) => {
    const inWeek = checked.filter(
      account => account.checkedAt !== null && account.checkedAt >= from && account.checkedAt < to,
    );
    return checked.length ? inWeek.filter(account => account.followsBack).length : null;
  };

  // A topic counts people, not posts: one loud account cannot make a topic
  const people = new Map<string, number>();
  for (const account of accounts) {
    if (account.status === 'dne') continue;
    for (const word of new Set(account.topics)) people.set(word, (people.get(word) ?? 0) + 1);
  }
  const topics = [...people.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, topicsMax)
    .map(([topic, n]) => ({
      topic,
      people: n,
      idea: `Post about ${topic}: ${n} people in your circle wrote about it.`,
    }));

  return {
    reached: engaged.length,
    follows: count('follow'),
    likes: count('like'),
    replies: count('reply'),
    followBacks: checked.length ? checked.filter(account => account.followsBack).length : null,
    checked: checked.length,
    mutualsThisWeek: mutualIn(now - WEEK_MS, now + 1),
    mutualsLastWeek: mutualIn(now - 2 * WEEK_MS, now - WEEK_MS),
    topics,
  };
}
