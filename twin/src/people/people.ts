import type { Db } from '../store/db';
import { NEVER_COVERED, NEVER_SAID, Records, normalizeHandle, parseHints } from '../store/records';
import type { HandleRow, PersonRow } from '../store/records';
import { fold, nameKey, nameTokens } from '../text';
import type { Group, HandleKind } from '../types';
import { GROUPS, TwinError } from '../types';
import type { Linker, Signal } from './linker';

/**
 * People as a host sees them: one person with all their handles, the questions the linker has, and the user's own
 * say over each (same or not, the group, never twin, the name).
 */

export interface HandleView {
  id: number;
  platform: string;
  kind: HandleKind;
  value: string;
  display: string;
  how: string;
}

export interface PersonView {
  id: number;
  name: string;
  group: Group;
  groupBy: 'twin' | 'user';
  never: boolean;
  // `never` only because a same-named account is "never", until the user says whether the two are one person
  covered: boolean;
  avaId: string | null;
  handles: HandleView[];
  // The user's own messages to them, and theirs to the user, in one-to-one chats
  mine: number;
  theirs: number;
  lastAt: number | null;
}

export interface Question {
  id: number;
  score: number;
  // Why it is asked, in the linker's rule names (the host words them)
  signals: string[];
  a: PersonView;
  b: PersonView;
}

const RULE_WORDS: Record<string, string> = {
  same_card_name: 'two contact cards with the same name',
  same_account_name: 'two accounts with the same name on one app',
  shared_number: 'two contacts with the same number',
  shared_email: 'two contacts with the same email address',
  shared_account: 'two contacts with the same account',
  same_stated_handle: 'both said the same account is theirs',
  same_full_name: 'the same full name',
  same_first_name: 'the same first name',
  similar_name: 'a very similar name',
  name_within_name: 'one name inside the other',
  username_from_name: 'a username made from the name',
  username_has_name: 'a username that holds the name',
};

export const ruleWords = (rule: string) => RULE_WORDS[rule] ?? rule.replace(/_/g, ' ');

export class People {
  private readonly records: Records;

  constructor(
    private readonly db: Db,
    private readonly linker: Linker,
    private readonly changed: () => void,
  ) {
    this.records = new Records(db);
  }

  private view(person: PersonRow): PersonView {
    // Counted from the indexes, a chat at a time: a list of people must not read every message there is
    const counts = { mine: 0, theirs: 0, last: null as number | null };
    for (const chat of this.db.all<{ id: number }>(
      'SELECT id FROM conversations WHERE is_group = 0 AND handle_id IN (SELECT id FROM handles WHERE person_id = ?)',
      person.id,
    )) {
      const side = (mine: number) =>
        this.db.get<{ n: number }>(
          'SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND mine = ?',
          chat.id,
          mine,
        )?.n ?? 0;
      counts.mine += side(1);
      counts.theirs += side(0);
      const last = this.db.get<{ at: number | null }>(
        'SELECT MAX(at) AS at FROM messages WHERE conversation_id = ?',
        chat.id,
      )?.at;
      if (last != null && (counts.last === null || last > counts.last)) counts.last = last;
    }
    return {
      id: person.id,
      name: person.name,
      group: person.grp,
      groupBy: person.grp_by,
      never: person.never !== 0,
      covered: person.never === NEVER_COVERED,
      avaId: person.ava_id,
      handles: this.records.handlesOf(person.id).map(handleView),
      mine: counts.mine,
      theirs: counts.theirs,
      lastAt: counts.last,
    };
  }

  get(id: number): PersonView {
    const person = this.records.person(id);
    if (!person) throw new TwinError('not_found', 'That person is not here any more.');
    return this.view(person);
  }

  /** People the user has chats with first (most recent first), then the rest by name. */
  list(options: { query?: string; limit?: number } = {}): { people: PersonView[]; total: number } {
    const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
    const query = fold(options.query ?? '').trim();
    const rows = this.db.all<PersonRow & { last: number | null }>(
      `SELECT p.*, (SELECT MAX((SELECT MAX(m.at) FROM messages m WHERE m.conversation_id = c.id))
                      FROM conversations c JOIN handles h ON h.id = c.handle_id
                     WHERE h.person_id = p.id AND c.is_group = 0) AS last
         FROM people p`,
    );
    let matched = rows;
    if (query) {
      const byHandle = new Set(
        this.db
          .all<{ person_id: number }>(
            "SELECT DISTINCT person_id FROM handles WHERE value LIKE ? ESCAPE '\\'",
            `%${query.replace(/[\\%_]/g, '\\$&')}%`,
          )
          .map(row => row.person_id),
      );
      matched = rows.filter(row => fold(row.name).includes(query) || byHandle.has(row.id));
    }
    matched.sort((a, b) => (b.last ?? 0) - (a.last ?? 0) || a.name.localeCompare(b.name));
    return { people: matched.slice(0, limit).map(row => this.view(row)), total: matched.length };
  }

  questions(limit = 50): Question[] {
    const rows = this.db.all<{ id: number; a: number; b: number; score: number; signals: string }>(
      "SELECT id, a, b, score, signals FROM links WHERE state = 'open' ORDER BY score DESC, id LIMIT ?",
      limit,
    );
    const questions: Question[] = [];
    for (const row of rows) {
      const a = this.records.person(row.a);
      const b = this.records.person(row.b);
      // A person merged or removed since the question was written takes it with them
      if (!a || !b) {
        this.db.run('DELETE FROM links WHERE id = ?', row.id);
        continue;
      }
      let signals: Signal[] = [];
      try {
        signals = JSON.parse(row.signals) as Signal[];
      } catch {
        signals = [];
      }
      questions.push({
        id: row.id,
        score: row.score,
        signals: signals.map(signal => signal.rule),
        a: this.view(a),
        b: this.view(b),
      });
    }
    return questions;
  }

  /** The user's answer to a question: one person, or kept apart for good. */
  answer(linkId: number, answer: 'same' | 'different'): { person: PersonView | null } {
    const link = this.db.get<{ id: number; a: number; b: number; state: string; signals: string }>(
      'SELECT id, a, b, state, signals FROM links WHERE id = ?',
      linkId,
    );
    if (!link || link.state !== 'open') throw new TwinError('not_found', 'That question was already answered.');
    return this.db.tx(() => {
      this.db.run('UPDATE links SET state = ?, answered_at = ? WHERE id = ?', answer, this.db.now(), link.id);
      if (answer === 'different') {
        for (const one of this.records.handlesOf(link.a)) {
          for (const other of this.records.handlesOf(link.b)) this.records.keepApart(one.id, other.id);
        }
        // Two people: a "never" said of one no longer covers the other
        if (this.records.uncover()) this.changed();
        return { person: null };
      }
      const kept = this.records.merge(link.a, link.b, ['user'], 'user');
      if (kept === null)
        throw new TwinError(
          'invalid',
          'You said before that these are different people. Unlink is undone from the person.',
        );
      // What is now known about the joined person may settle, or raise, other questions
      this.linker.run();
      this.records.uncover();
      this.changed();
      return { person: this.get(kept) };
    });
  }

  /** Makes two people one on the user's word, without a question having been asked. */
  merge(a: number, b: number): PersonView {
    if (!this.records.person(a) || !this.records.person(b))
      throw new TwinError('not_found', 'That person is not here any more.');
    // The user's word now outweighs what they said before
    this.db.run(
      `DELETE FROM apart WHERE (a IN (SELECT id FROM handles WHERE person_id = ?1) AND b IN (SELECT id FROM handles WHERE person_id = ?2))
          OR (a IN (SELECT id FROM handles WHERE person_id = ?2) AND b IN (SELECT id FROM handles WHERE person_id = ?1))`,
      a,
      b,
    );
    const kept = this.records.merge(a, b, ['user'], 'user');
    if (kept === null) throw new TwinError('invalid', 'These two could not be joined.');
    // What is now known about the joined person may settle, or raise, other questions
    this.linker.run();
    this.records.uncover();
    this.changed();
    return this.get(kept);
  }

  /** Takes a handle off its person: it becomes a person of its own, and is never linked back by the twin. */
  unlink(handleId: number): { person: PersonView; from: PersonView } {
    const handle = this.records.handle(handleId);
    if (!handle) throw new TwinError('not_found', 'That handle is not here any more.');
    const others = this.records.handlesOf(handle.person_id).filter(other => other.id !== handle.id);
    if (!others.length) throw new TwinError('invalid', 'That is this person’s only handle.');
    const from = handle.person_id;
    const created = this.db.tx(() => {
      // "Never write as me" was said of the person this was part of: it holds for the part taken off
      // (a cover is carried as a cover: it lifts when no open question holds it)
      const never = this.records.person(from)?.never ?? 0;
      const id = this.db.run(
        'INSERT INTO people (name, never, created_at) VALUES (?, ?, ?)',
        handle.display,
        never,
        this.db.now(),
      ).id;
      this.db.run('UPDATE handles SET person_id = ? WHERE id = ?', id, handle.id);
      for (const other of others) this.records.keepApart(handle.id, other.id);
      this.records.rename(from);
      return id;
    });
    // The part taken off may be someone the twin should ask about, and a cover it carried needs its question
    this.linker.run();
    this.records.uncover();
    this.changed();
    return { person: this.get(created), from: this.get(from) };
  }

  setGroup(id: number, group: Group): PersonView {
    if (!GROUPS.includes(group)) throw new TwinError('invalid', 'That is not one of the groups.');
    if (!this.records.person(id)) throw new TwinError('not_found', 'That person is not here any more.');
    this.db.run("UPDATE people SET grp = ?, grp_by = 'user' WHERE id = ?", group, id);
    this.changed();
    return this.get(id);
  }

  rename(id: number, name: string): PersonView {
    const cleaned = name.trim().slice(0, 120);
    if (!cleaned) throw new TwinError('invalid', 'A name cannot be empty.');
    if (!this.records.person(id)) throw new TwinError('not_found', 'That person is not here any more.');
    this.db.run("UPDATE people SET name = ?, name_by = 'user' WHERE id = ?", cleaned, id);
    return this.get(id);
  }

  /**
   * Never twin: nothing is learned from the chats with them and no draft is made for them. What was already learned
   * about them is deleted now.
   *
   * A same-named account on the same app that the user has not yet told apart may be this person, read another
   * way. "Never" covers it until they answer: nothing is drafted for it or learned from it meanwhile, and nothing
   * of it is deleted, because it may just as well be someone else. Saying "different", or taking the "never" back,
   * lifts the cover.
   */
  setNever(id: number, never: boolean): PersonView {
    if (!this.records.person(id)) throw new TwinError('not_found', 'That person is not here any more.');
    this.db.tx(() => {
      this.db.run('UPDATE people SET never = ? WHERE id = ?', never ? NEVER_SAID : 0, id);
      if (never) {
        this.records.forgetPerson(id, false);
        // Their card is made of the user's words to them: gone now, not at the next measure
        this.db.run('DELETE FROM style_cards WHERE scope = ?', `person:${id}`);
        for (const other of this.records.sameNamed(id)) {
          this.db.run('UPDATE people SET never = ? WHERE id = ? AND never = 0', NEVER_COVERED, other);
          this.db.run('DELETE FROM style_cards WHERE scope = ?', `person:${other}`);
        }
        this.db.touch('pairs');
      }
      this.records.uncover();
    });
    this.changed();
    return this.get(id);
  }

  /**
   * Who a name or a handle means, and how to reach them on `platform` ("tag Tunde on IG"). One person: their handle
   * there (null when they have none). Several: the candidates, for the host to ask; nothing is picked.
   */
  resolve(
    text: string,
    options: { platform?: string } = {},
  ): { person: PersonView; handle: HandleView | null } | { candidates: PersonView[] } | null {
    const typed = text.trim();
    if (!typed) return null;
    const found = new Map<number, number>();
    const note = (personId: number, rank: number) => found.set(personId, Math.min(found.get(personId) ?? 9, rank));
    for (const kind of ['phone', 'email', 'username'] as const) {
      const normal = normalizeHandle({ platform: 'any', kind, value: typed }, this.db.settings().dialCode);
      if (!normal) continue;
      for (const row of this.db.all<HandleRow>(
        'SELECT * FROM handles WHERE kind = ? AND value = ?',
        kind,
        normal.value,
      ))
        note(row.person_id, 0);
    }
    const key = nameKey(typed);
    if (key) {
      for (const row of this.db.all<PersonRow>('SELECT * FROM people')) {
        const own = nameKey(row.name);
        if (own === key) note(row.id, 1);
        else if (nameTokens(row.name)[0] === key) note(row.id, 3);
      }
      for (const row of this.db.all<HandleRow>("SELECT * FROM handles WHERE kind = 'name' AND value = ?", key))
        note(row.person_id, 2);
    }
    if (!found.size) return null;
    const best = Math.min(...found.values());
    const ids = [...found].filter(([, rank]) => rank === best).map(([id]) => id);
    if (ids.length > 1) return { candidates: ids.slice(0, 8).map(id => this.get(id)) };
    const person = this.get(ids[0]);
    const platform = options.platform?.toLowerCase();
    const order: HandleKind[] = ['username', 'phone', 'email', 'name'];
    const handle = platform
      ? (person.handles
          .filter(each => each.platform === platform)
          .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0] ?? null)
      : null;
    return { person, handle };
  }

  /** People a host already knows (Ava's People), as one source: their card links them like a contact's. */
  hints(id: number): string[] {
    return parseHints(this.records.person(id)?.hints ?? '[]');
  }

  relink(): { linked: number; asked: number } {
    return this.linker.run();
  }
}

export const handleView = (handle: HandleRow): HandleView => ({
  id: handle.id,
  platform: handle.platform,
  kind: handle.kind,
  value: handle.value,
  display: handle.display,
  how: handle.how,
});
