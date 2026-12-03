import type { Db } from '../store/db';
import { dice, sameWords, trigrams, words } from '../text';

/**
 * The reply index: the user's past answers, searched by what was being answered. Words (BM25) find the moment,
 * character trigrams forgive spelling and short forms; the same person, then the same group, then recency lift a
 * match. Built in memory from the `pairs` table and thrown away when the pairs change.
 */

export interface IndexedPair {
  id: number;
  // Null for a pair made from the user's correction
  conversationId: number | null;
  personId: number;
  group: string;
  incoming: string;
  reply: string;
  at: number;
  weight: number;
  origin: 'history' | 'feedback';
  // How many different people the user said these same words to. One: the words belong to that conversation.
  // Several: it is how the user talks
  spread: number;
}

export interface Hit {
  pair: IndexedPair;
  // How alike the two incoming messages are, 0..1
  sim: number;
  // The same, lifted or lowered by who it was to, how long ago, and whether it is a correction
  score: number;
}

/** A plug-in point (docs/twin/architecture.md): how alike two messages are. An embedder can replace it. */
export type Similarity = (a: string, b: string) => number;

const K1 = 1.2;
const B = 0.5;
const YEAR_MS = 365 * 24 * 60 * 60_000;
// With no word in common, trigrams alone are tried only on an index this small
const TRIGRAM_SCAN_MAX = 20_000;

interface Doc {
  pair: IndexedPair;
  tokens: Map<string, number>;
  length: number;
  grams: Set<string>;
  plain: string;
}

export class ReplyIndex {
  private built = -1;
  private docs: Doc[] = [];
  private postings = new Map<string, number[]>();
  private averageLength = 1;

  constructor(
    private readonly db: Db,
    private readonly similarity?: Similarity,
  ) {}

  private ensure(): void {
    const mark = this.db.mark('pairs');
    if (mark === this.built) return;
    const rows = this.db.all<{
      id: number;
      conversation_id: number | null;
      person_id: number;
      grp: string | null;
      incoming: string;
      reply: string;
      at: number;
      weight: number;
      origin: 'history' | 'feedback';
    }>(
      `SELECT pairs.id, pairs.conversation_id, pairs.person_id, people.grp, pairs.incoming, pairs.reply, pairs.at, pairs.weight, pairs.origin
         FROM pairs LEFT JOIN people ON people.id = pairs.person_id
        WHERE COALESCE(people.never, 0) = 0
        ORDER BY pairs.id`,
    );
    this.docs = [];
    this.postings = new Map();
    let total = 0;
    for (const row of rows) {
      const list = words(row.incoming);
      const tokens = new Map<string, number>();
      for (const token of list) tokens.set(token, (tokens.get(token) ?? 0) + 1);
      const index = this.docs.length;
      this.docs.push({
        pair: {
          id: row.id,
          conversationId: row.conversation_id,
          personId: row.person_id,
          group: row.grp ?? 'other',
          incoming: row.incoming,
          reply: row.reply,
          at: row.at,
          weight: row.weight,
          origin: row.origin,
          spread: 1,
        },
        tokens,
        length: list.length,
        grams: trigrams(row.incoming),
        plain: sameWords(row.incoming),
      });
      total += list.length;
      for (const token of tokens.keys()) {
        const posting = this.postings.get(token);
        if (posting) posting.push(index);
        else this.postings.set(token, [index]);
      }
    }
    const saidTo = new Map<string, Set<number>>();
    for (const doc of this.docs) {
      const reply = sameWords(doc.pair.reply);
      saidTo.set(reply, (saidTo.get(reply) ?? new Set()).add(doc.pair.personId));
    }
    for (const doc of this.docs) doc.pair.spread = saidTo.get(sameWords(doc.pair.reply))?.size ?? 1;
    this.averageLength = this.docs.length ? Math.max(1, total / this.docs.length) : 1;
    this.built = mark;
  }

  get size(): number {
    this.ensure();
    return this.docs.length;
  }

  search(
    incoming: string,
    options: {
      personId?: number | null;
      group?: string | null;
      exclude?: Set<number>;
      limit?: number;
      now?: number;
    } = {},
  ): Hit[] {
    this.ensure();
    const { personId = null, group = null, exclude, limit = 12, now = this.db.now() } = options;
    const queryTokens = [...new Set(words(incoming))];
    const querySet = new Set(queryTokens);
    const queryGrams = trigrams(incoming);
    const queryPlain = sameWords(incoming);
    const count = this.docs.length;
    const idf = (token: string) => {
      const frequency = this.postings.get(token)?.length ?? 0;
      return Math.log(1 + (count - frequency + 0.5) / (frequency + 0.5));
    };
    // The best a document could score: every query word, once, in a document of average length
    const ceiling = queryTokens.reduce((sum, token) => sum + idf(token), 0) || 1;
    const candidates = new Set<number>();
    for (const token of queryTokens) for (const index of this.postings.get(token) ?? []) candidates.add(index);
    if (!candidates.size && count <= TRIGRAM_SCAN_MAX)
      for (let index = 0; index < count; index += 1) candidates.add(index);

    const hits: Hit[] = [];
    for (const index of candidates) {
      const doc = this.docs[index];
      if (exclude?.has(doc.pair.id)) continue;
      let sim: number;
      if (queryPlain && queryPlain === doc.plain) sim = 1;
      else if (this.similarity) sim = this.similarity(incoming, doc.pair.incoming);
      else {
        let bm25 = 0;
        for (const token of queryTokens) {
          const frequency = doc.tokens.get(token);
          if (!frequency) continue;
          bm25 +=
            (idf(token) * frequency * (K1 + 1)) / (frequency + K1 * (1 - B + (B * doc.length) / this.averageLength));
        }
        // Words that are in the document but were not asked about count against it: "ok" is not "ok so where are you"
        const coverage = doc.length
          ? [...doc.tokens.keys()].filter(token => querySet.has(token)).length / doc.tokens.size
          : 0;
        sim = 0.5 * Math.min(1, bm25 / ceiling) * (0.5 + 0.5 * coverage) + 0.5 * dice(queryGrams, doc.grams);
      }
      if (sim <= 0.05) continue;
      const affinity =
        personId !== null && doc.pair.personId === personId ? 1 : group && doc.pair.group === group ? 0.85 : 0.7;
      const recency = 0.9 + 0.1 * Math.exp(-Math.max(0, now - doc.pair.at) / YEAR_MS);
      const corrected = 1 + 0.2 * Math.min(1, Math.max(0, doc.pair.weight - 1));
      hits.push({ pair: doc.pair, sim, score: Math.min(1, sim * affinity * recency * corrected) });
    }
    return hits.sort((a, b) => b.score - a.score || b.pair.at - a.pair.at).slice(0, limit);
  }
}
