import type { Db } from '../store/db';
import { Records, parseHints } from '../store/records';
import type { Group } from '../types';
import { GROUPS, TwinError } from '../types';
import { STYLE_ALGO, Tally, groupFromCard } from './card';
import type { StyleCard } from './card';
import { CUSTOMER, KIN, LANGUAGES, WORK } from './lexicons';
import type { LanguageLexicon } from './lexicons';
import { chats, messagesOf, ownMessagesOf, turnsOf } from './turns';

/**
 * Style models (docs/twin/data-model.md, "Versions"): each rebuild measures the user's own messages again and
 * writes a new version beside the old ones. One is active; any kept one can be made active again.
 */

export const VERSIONS_KEPT = 10;
// A group or a person gets a card of their own from this many of the user's messages
// A version is new when the user's messages grew by this much since it was first built
export const GROWTH = 1.25;
export const GROUP_CARD_MIN = 10;
export const PERSON_CARD_MIN = 20;

export interface ModelRow {
  id: number;
  version: number;
  algo: string;
  built_at: number;
  active: number;
  messages: number;
  first_messages: number;
  note: string;
}

export interface ModelInfo {
  version: number;
  algo: string;
  builtAt: number;
  active: boolean;
  messages: number;
  note: string;
}

const info = (row: ModelRow): ModelInfo => ({
  version: row.version,
  algo: row.algo,
  builtAt: row.built_at,
  active: row.active === 1,
  messages: row.messages,
  note: row.note,
});

/** The group a person's card and name suggest; null leaves them where they are. */
export function guessGroup(name: string, hints: string[], card: StyleCard | null): Group | null {
  const about = [name, ...hints].join(' | ');
  if (KIN.test(about)) return 'family';
  if (CUSTOMER.test(about)) return 'customer';
  if (hints.some(hint => /close friend/i.test(hint))) return 'friend';
  const fromCard = card ? groupFromCard(card) : null;
  if (fromCard) return fromCard;
  return WORK.test(hints.join(' | ')) ? 'work' : null;
}

export class StyleModels {
  private readonly records: Records;

  constructor(
    private readonly db: Db,
    private readonly lexicons: LanguageLexicon[] = LANGUAGES,
  ) {
    this.records = new Records(db);
  }

  active(): ModelRow | undefined {
    return this.db.get<ModelRow>('SELECT * FROM style_models WHERE active = 1');
  }

  versions(): ModelInfo[] {
    return this.db.all<ModelRow>('SELECT * FROM style_models ORDER BY version DESC').map(info);
  }

  activate(version: number): ModelInfo {
    const row = this.db.get<ModelRow>('SELECT * FROM style_models WHERE version = ?', version);
    if (!row) throw new TwinError('not_found', 'That version is not kept any more.');
    this.db.tx(() => {
      this.db.run('UPDATE style_models SET active = 0');
      this.db.run('UPDATE style_models SET active = 1 WHERE id = ?', row.id);
    });
    return info({ ...row, active: 1 });
  }

  /**
   * The user's own messages a model is built from: the same ones `rebuild` counts, so a person marked "never twin"
   * does not make every later look seem like growth.
   */
  private learnable(): number {
    return this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         LEFT JOIN handles h ON h.id = c.handle_id
         LEFT JOIN people p ON p.id = h.person_id
        WHERE m.mine = 1 AND m.kind = 'text' AND COALESCE(p.never, 0) = 0`,
    )!.n;
  }

  /** Whether the active model is missing, was built by older code, or is behind by `behind` of the user's messages. */
  stale(behind: number): boolean {
    const active = this.active();
    if (!active || active.algo !== STYLE_ALGO) return true;
    const mine = this.learnable();
    return mine - active.messages >= behind;
  }

  /**
   * People the user never wrote to are placed from their name and card labels alone (`skip`: those placed from how
   * the user writes to them). A group the user chose is left alone.
   */
  placeByName(skip: Set<number> = new Set()): void {
    for (const person of this.db.all<{ id: number; name: string; hints: string; grp: Group; mine: number }>(
      `SELECT p.id, p.name, p.hints, p.grp,
              (SELECT COUNT(*) FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN handles h ON h.id = c.handle_id
                WHERE h.person_id = p.id AND c.is_group = 0 AND m.mine = 1) AS mine
         FROM people p WHERE p.grp_by = 'twin'`,
    )) {
      if (skip.has(person.id) || (!skip.size && person.mine > 0)) continue;
      const group = guessGroup(person.name, parseHints(person.hints), null) ?? 'other';
      if (group !== person.grp) this.db.run('UPDATE people SET grp = ? WHERE id = ?', group, person.id);
    }
  }

  /**
   * Brings the cards up to date after data changed (an import, a live read, a merge). It is a new version only when
   * there is no model, the measuring code changed, or the user's messages grew by a quarter since the version was
   * first built; otherwise the active version is measured again in place, so versions stay few and comparable.
   * Null when the user has no messages to learn from.
   */
  refresh(note = ''): ModelInfo | null {
    const active = this.active();
    const mine = this.learnable();
    if (!mine && !active) {
      this.placeByName();
      return null;
    }
    const grown =
      !active ||
      active.algo !== STYLE_ALGO ||
      mine >= Math.max(active.first_messages * GROWTH, active.first_messages + 1);
    return this.rebuild(note, { replace: !grown });
  }

  /**
   * Measures everything again and makes the result the active version. People the twin placed in a group are placed
   * again from their new card; a group the user chose is left alone.
   */
  rebuild(note = '', options: { replace?: boolean } = {}): ModelInfo {
    return this.db.tx(() => {
      const everyone = new Tally(this.lexicons);
      const perPerson = new Map<number, Tally>();
      for (const chat of chats(this.db)) {
        if (chat.never) continue;
        const own = ownMessagesOf(turnsOf(messagesOf(this.db, chat.id)));
        if (!own.length) continue;
        let tally: Tally | null = null;
        if (!chat.is_group && chat.person_id !== null) {
          tally = perPerson.get(chat.person_id) ?? new Tally(this.lexicons);
          perPerson.set(chat.person_id, tally);
        }
        for (const message of own) {
          everyone.add(message);
          tally?.add(message);
        }
      }
      const all = everyone.card('all', null);

      // First pass: a card per person against everyone, to see how the user treats them; then their group
      const groupOf = new Map<number, Group>();
      for (const [personId, tally] of perPerson) {
        const person = this.records.person(personId);
        if (!person) continue;
        let group = person.grp;
        if (person.grp_by === 'twin') {
          // The person's own numbers, not yet leaning on anyone's: the group is what they will lean on
          group = guessGroup(person.name, parseHints(person.hints), tally.card(`person:${personId}`, null)) ?? 'other';
          if (group !== person.grp) this.db.run('UPDATE people SET grp = ? WHERE id = ?', group, personId);
        }
        groupOf.set(personId, group);
      }
      this.placeByName(new Set(perPerson.keys()));

      const perGroup = new Map<Group, Tally>();
      for (const chat of chats(this.db)) {
        if (chat.never || chat.is_group || chat.person_id === null) continue;
        const group = groupOf.get(chat.person_id);
        if (!group) continue;
        const tally = perGroup.get(group) ?? new Tally(this.lexicons);
        perGroup.set(group, tally);
        for (const message of ownMessagesOf(turnsOf(messagesOf(this.db, chat.id)))) tally.add(message);
      }

      const cards: StyleCard[] = [all];
      const groupCards = new Map<Group, StyleCard>();
      for (const group of GROUPS) {
        const tally = perGroup.get(group);
        if (!tally || tally.n < GROUP_CARD_MIN) continue;
        const card = tally.card(`group:${group}`, all);
        groupCards.set(group, card);
        cards.push(card);
      }
      for (const [personId, tally] of perPerson) {
        if (tally.n < PERSON_CARD_MIN) continue;
        cards.push(tally.card(`person:${personId}`, groupCards.get(groupOf.get(personId) ?? 'other') ?? all));
      }

      // `replace` keeps the version: the same way of measuring over changed data (a merge, a live read) is not a new
      // model to compare against the last one
      const current = options.replace ? this.active() : undefined;
      let modelId: number;
      if (current && current.algo === STYLE_ALGO) {
        modelId = current.id;
        this.db.run('DELETE FROM style_cards WHERE model_id = ?', modelId);
        this.db.run(
          'UPDATE style_models SET built_at = ?, messages = ? WHERE id = ?',
          this.db.now(),
          everyone.n,
          modelId,
        );
      } else {
        const last = this.db.get<{ version: number | null }>('SELECT MAX(version) AS version FROM style_models');
        this.db.run('UPDATE style_models SET active = 0');
        modelId = this.db.run(
          'INSERT INTO style_models (version, algo, built_at, active, messages, first_messages, note) VALUES (?, ?, ?, 1, ?, ?, ?)',
          (last?.version ?? 0) + 1,
          STYLE_ALGO,
          this.db.now(),
          everyone.n,
          everyone.n,
          note.slice(0, 200),
        ).id;
      }
      for (const card of cards) {
        this.db.run(
          'INSERT INTO style_cards (model_id, scope, messages, card) VALUES (?, ?, ?, ?)',
          modelId,
          card.scope,
          card.messages,
          JSON.stringify(card),
        );
      }
      // Only the newest few versions are kept
      const old = this.db.all<{ id: number }>(
        'SELECT id FROM style_models WHERE active = 0 ORDER BY version DESC LIMIT -1 OFFSET ?',
        VERSIONS_KEPT - 1,
      );
      for (const { id } of old) {
        this.db.run('DELETE FROM style_cards WHERE model_id = ?', id);
        this.db.run('DELETE FROM style_models WHERE id = ?', id);
      }
      this.db.touch('pairs');
      return info(this.db.get<ModelRow>('SELECT * FROM style_models WHERE id = ?', modelId)!);
    });
  }

  private stored(scope: string): StyleCard | null {
    const active = this.active();
    if (!active) return null;
    const row = this.db.get<{ card: string }>(
      'SELECT card FROM style_cards WHERE model_id = ? AND scope = ?',
      active.id,
      scope,
    );
    if (!row) return null;
    try {
      return JSON.parse(row.card) as StyleCard;
    } catch {
      return null;
    }
  }

  /**
   * The card for a scope. A person with too few messages of their own gets their group's card, and a group with too
   * few gets everyone's; `basis` says which was used. Null: nothing has been learned yet.
   */
  card(scope: string): StyleCard | null {
    const own = this.stored(scope);
    if (own) return own;
    const person = /^person:(\d+)$/.exec(scope);
    if (person) {
      const row = this.records.person(Number(person[1]));
      if (!row || row.never) return null;
      const group = this.stored(`group:${row.grp}`) ?? this.stored('all');
      return group ? { ...group, scope, messages: 0, basis: group.scope } : null;
    }
    if (/^group:/.test(scope)) {
      const all = this.stored('all');
      return all ? { ...all, scope, messages: 0, basis: all.scope } : null;
    }
    return null;
  }
}
