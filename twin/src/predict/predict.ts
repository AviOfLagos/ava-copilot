import type { Db } from '../store/db';
import { conversationKey } from '../store/ingest';
import { Records } from '../store/records';
import { fold, nameKey, sameWords } from '../text';
import type { TextGenerator } from '../types';
import { TwinError } from '../types';
import type { StyleCard } from '../voice/card';
import { distance, measure, vectorOf } from '../voice/features';
import type { Hit, ReplyIndex } from '../voice/index';
import type { StyleModels } from '../voice/models';
import { retrieval } from './retrieval';
import { sensitiveIn } from './sensitive';
import type { Sensitive } from './sensitive';
import { examplesFrom, styled, voiceBlock } from './styled';
import type { Candidate, Example, PredictInput, Predictor, ReplyRequest } from './types';

/**
 * A draft, end to end (docs/twin/architecture.md, "Predict"): who it is to, their card, the user's answers in
 * similar moments, every predictor's proposals, ranked by how well each fits the card. The twin returns words; it
 * never sends.
 */

export const CANDIDATES_MAX = 3;
const HITS = 12;

export interface Draft {
  id: number | null;
  personId: number | null;
  candidates: Candidate[];
  // The user's own past answers the draft leaned on, for the user to see
  examples: Example[];
  sensitive: Sensitive | null;
  generator: 'none' | 'local' | 'cloud';
  version: number | null;
  // Why there is nothing to offer, when there is not
  reason?: 'never_twin' | 'nothing_learned' | 'nothing_similar';
}

export interface Guidance {
  personId: number | null;
  // A block for a host's own model: how the user writes to this person, and examples when they may be shown
  text: string;
  examples: Example[];
  version: number | null;
  sensitive: Sensitive | null;
}

/** Phrases the user's rules forbid: `never say "kindly"`, `don't use "dear"`. */
export function bannedPhrases(rules: string[]): string[] {
  const banned: string[] = [];
  for (const rule of rules) {
    if (!/\b(?:never|don'?t|do not|stop|no)\b/i.test(rule)) continue;
    for (const match of rule.matchAll(/["“']([^"”']{2,40})["”']/g)) banned.push(fold(match[1]));
  }
  return banned;
}

export class Predict {
  private readonly records: Records;
  private readonly predictors: Predictor[] = [retrieval, styled];

  constructor(
    private readonly db: Db,
    private readonly models: StyleModels,
    private readonly index: ReplyIndex,
    private readonly generator: () => TextGenerator | null,
  ) {
    this.records = new Records(db);
  }

  register(predictor: Predictor): void {
    const at = this.predictors.findIndex(each => each.name === predictor.name);
    if (at >= 0) this.predictors[at] = predictor;
    else this.predictors.push(predictor);
  }

  /** The person a request is about: given, or the one the named chat is with. */
  personOf(request: { person?: number; chat?: string; platform?: string }): number | null {
    if (request.person !== undefined) {
      if (!this.records.person(request.person)) throw new TwinError('not_found', 'That person is not here any more.');
      return request.person;
    }
    const chat = request.chat?.trim();
    if (!chat) return null;
    const platform = (request.platform ?? 'whatsapp').toLowerCase();
    const byChat = this.db.get<{ person_id: number | null }>(
      `SELECT h.person_id FROM conversations c LEFT JOIN handles h ON h.id = c.handle_id
        WHERE c.platform = ? AND c.key = ? AND c.is_group = 0`,
      platform,
      conversationKey(chat),
    );
    if (byChat?.person_id) return byChat.person_id;
    const byName = this.db.all<{ person_id: number }>(
      "SELECT person_id FROM handles WHERE platform = ? AND kind = 'name' AND value = ?",
      platform,
      nameKey(chat),
    );
    return byName.length === 1 ? byName[0].person_id : null;
  }

  private rules(personId: number | null, group: string | null): string[] {
    const scopes = ['all'];
    if (group) scopes.push(`group:${group}`);
    if (personId !== null) scopes.push(`person:${personId}`);
    return this.db
      .all<{ text: string }>(
        `SELECT text FROM style_rules WHERE scope IN (${scopes.map(() => '?').join(', ')}) ORDER BY id`,
        ...scopes,
      )
      .map(row => row.text);
  }

  /** Whether every source that holds this person's chats may be shown to a cloud model, and the user allows any. */
  cloudAllowed(personId: number | null): boolean {
    if (!this.db.settings().cloudDrafts) return false;
    if (personId === null)
      return (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sources WHERE cloud = 0')?.n ?? 0) === 0;
    const closed = this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM sources s WHERE s.cloud = 0 AND s.id IN (
         SELECT DISTINCT m.source_id FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
           JOIN handles h ON h.id = c.handle_id
          WHERE h.person_id = ?)`,
      personId,
    );
    return (closed?.n ?? 0) === 0;
  }

  /** Past answers a cloud model may see: only those from chats whose sources the user opened to it. */
  private cloudHits(hits: Hit[], personId: number | null): Hit[] {
    const closed = new Set(
      this.db
        .all<{ conversation_id: number }>(
          `SELECT DISTINCT m.conversation_id FROM messages m JOIN sources s ON s.id = m.source_id WHERE s.cloud = 0`,
        )
        .map(row => row.conversation_id),
    );
    return hits.filter(hit =>
      hit.pair.conversationId === null ? hit.pair.personId === personId : !closed.has(hit.pair.conversationId),
    );
  }

  private frame(request: ReplyRequest, exclude?: Set<number>) {
    const personId = this.personOf(request);
    const person = personId === null ? null : (this.records.person(personId) ?? null);
    const group = person?.grp ?? null;
    const card = this.models.card(personId === null ? 'all' : `person:${personId}`) ?? this.models.card('all');
    const incoming = request.incoming.trim();
    const ask = (request.ask ?? '').trim();
    const hits = incoming || ask ? this.index.search(incoming || ask, { personId, group, exclude, limit: HITS }) : [];
    return { personId, person, group, card, incoming, ask, hits, rules: this.rules(personId, group) };
  }

  /**
   * What the user would likely say. `exclude` leaves pairs out of the examples (the quiz asks about a real pair and
   * must not be shown its answer); `keep: false` returns a draft without storing it.
   */
  async reply(request: ReplyRequest, options: { exclude?: Set<number>; keep?: boolean } = {}): Promise<Draft> {
    const { personId, person, group, card, incoming, ask, hits, rules } = this.frame(request, options.exclude);
    const version = this.models.active()?.version ?? null;
    const sensitive = sensitiveIn(incoming, ask);
    const empty = (reason: Draft['reason']): Draft => ({
      id: null,
      personId,
      candidates: [],
      examples: [],
      sensitive,
      generator: 'none',
      version,
      reason,
    });
    if (person?.never) return empty('never_twin');
    if (!card) return empty('nothing_learned');

    const given = this.generator();
    const usable = given && (given.local || this.cloudAllowed(personId)) ? given : null;
    const shown = usable && !usable.local ? this.cloudHits(hits, personId) : hits;
    const input: PredictInput = {
      personId,
      name: person?.name ?? null,
      group,
      card,
      rules,
      incoming,
      ask,
      context: request.context ?? [],
      hits: shown,
      generator: usable,
      signal: request.signal,
    };
    const proposed: Candidate[] = [];
    let wrote = false;
    for (const predictor of this.predictors) {
      try {
        // The no-model predictor always sees everything: nothing it reads leaves this computer
        const found = await predictor.predict(predictor.name === 'retrieval' ? { ...input, hits } : input);
        if (found.length && predictor.name !== 'retrieval' && usable) wrote = true;
        proposed.push(...found);
      } catch (error) {
        if (request.signal?.aborted) throw error;
        // One predictor failing (a model that is down) leaves the others' proposals
      }
    }
    const candidates = this.rank(proposed, card, rules);
    const draft: Draft = {
      id: null,
      personId,
      candidates,
      examples: candidates.length ? examplesFrom(hits, personId, true, 5) : [],
      sensitive: sensitive ?? sensitiveIn(...candidates.map(candidate => candidate.text)),
      generator: wrote ? (usable!.local ? 'local' : 'cloud') : 'none',
      version,
    };
    if (!candidates.length) draft.reason = 'nothing_similar';
    if (options.keep !== false) {
      // A moment with no draft is kept too: the user may say what they would have written, and that is learned
      draft.id = this.db.run(
        'INSERT INTO drafts (person_id, incoming, ask, candidates, model_version, generator, sensitive, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        personId,
        incoming,
        ask,
        JSON.stringify(candidates),
        version,
        draft.generator,
        draft.sensitive,
        this.db.now(),
      ).id;
    }
    return draft;
  }

  /** Proposals as offered: the user's banned phrases dropped, repeats folded, best fit to the card first. */
  rank(proposed: Candidate[], card: StyleCard, rules: string[]): Candidate[] {
    const banned = bannedPhrases(rules);
    const seen = new Set<string>();
    const ranked: Candidate[] = [];
    for (const candidate of proposed) {
      const text = candidate.text.trim();
      const plain = sameWords(text);
      if (!text || seen.has(plain)) continue;
      if (banned.some(phrase => fold(text).includes(phrase))) continue;
      seen.add(plain);
      const fit = 1 / (1 + distance(vectorOf(measure(text)), card.profile));
      ranked.push({ ...candidate, text, score: Math.round((0.6 * candidate.score + 0.4 * fit) * 1000) / 1000 });
    }
    return ranked.sort((a, b) => b.score - a.score).slice(0, CANDIDATES_MAX);
  }

  /**
   * For a host that writes with its own model: how the user writes to this person, as a block for its prompt.
   * `cloud` says the host's model is not on this computer; the user's past messages are then given only where they
   * allowed it, and the description of the style (no message in it) is given either way.
   */
  guidance(request: {
    person?: number;
    chat?: string;
    platform?: string;
    incoming?: string;
    cloud?: boolean;
  }): Guidance | null {
    const { personId, person, card, hits, rules, incoming } = this.frame({
      ...request,
      incoming: request.incoming ?? '',
    });
    if (person?.never || !card) return null;
    const cloud = request.cloud !== false;
    const allowed = !cloud || this.cloudAllowed(personId);
    const examples = allowed ? examplesFrom(cloud ? this.cloudHits(hits, personId) : hits, personId, !cloud, 6) : [];
    const sensitive = sensitiveIn(incoming);
    const text = [
      voiceBlock(card, rules, examples, person?.name ?? null),
      sensitive
        ? `This message is about ${sensitive}: draft only, and say plainly that the user must check it before it goes.`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    return { personId, text, examples, version: this.models.active()?.version ?? null, sensitive };
  }

  /** What a cloud draft for this person would send, in plain words. Asking sends nothing. */
  leaves(request: { person?: number; chat?: string; platform?: string }): { allowed: boolean; items: string[] } {
    const personId = this.personOf(request);
    return {
      allowed: this.cloudAllowed(personId),
      items: [
        'A description of how you write to this person (length, capitals, punctuation, emoji, greetings). No message is in it.',
        'The name you have for this person.',
        'Rules you typed on the style card.',
        'Up to 8 of your own past replies from chats in sources you opened to the cloud model: those to this person with what they had said, and short phrases you use with several people.',
        'The message being answered and up to 8 lines before it in that chat.',
        'Never: your contacts, anyone else’s words, numbers or long answers you gave other people, or messages from sources you kept local.',
      ],
    };
  }
}
