import { nameKey, normalizeEmail, normalizePhone, normalizeUsername, stripInvisible } from '../text';
import type { Group, HandleHow, HandleKind, SeenHandle } from '../types';
import type { Db } from './db';

/**
 * People and their handles as rows, and the few moves every part makes on them: see a handle, merge two people,
 * keep two handles apart. Every handle belongs to exactly one person.
 */

export interface HandleRow {
  id: number;
  person_id: number;
  platform: string;
  kind: HandleKind;
  value: string;
  display: string;
  how: HandleHow;
}

export interface PersonRow {
  id: number;
  name: string;
  name_by: 'twin' | 'user';
  grp: Group;
  grp_by: 'twin' | 'user';
  hints: string;
  // 0, NEVER_SAID or NEVER_COVERED
  never: number;
  autopilot: number;
  ava_id: string | null;
  created_at: number;
}

export interface NormalHandle {
  platform: string;
  kind: HandleKind;
  value: string;
  display: string;
}

/** `people.never`: the user said "never write as me to them". */
export const NEVER_SAID = 1;
/**
 * `people.never`: they said it of a same-named account on the same app, and have not yet said whether the two are
 * one person. Nothing is drafted for or learned from this one meanwhile, and nothing of theirs is deleted.
 */
export const NEVER_COVERED = 2;

/** SQL: a name on one app that both people go by. */
const SHARED_NAME = (one: string, other: string) =>
  `SELECT 1 FROM handles mine JOIN handles theirs
      ON theirs.kind = 'name' AND theirs.platform = mine.platform AND theirs.value = mine.value
    WHERE mine.kind = 'name' AND mine.person_id = ${one} AND theirs.person_id = ${other}`;

// Questions put by ingest on a fact (a shared identifier, one name on one app), not scored by the linker: a merge
// keeps them, since the fact still holds for the joined person
const ASKED_ON_A_FACT = /"rule":"(?:shared_number|shared_email|shared_account|same_stated_handle|same_account_name)"/;

/** A handle as it is stored and compared, or null when what was written is not one. */
export function normalizeHandle(seen: SeenHandle, dialCode: string | null): NormalHandle | null {
  const written = stripInvisible(seen.value ?? '').trim();
  if (!written) return null;
  const display = (seen.display ?? written).trim().slice(0, 120);
  let value: string | null;
  if (seen.kind === 'phone') value = normalizePhone(written, dialCode);
  else if (seen.kind === 'email') value = normalizeEmail(written);
  else if (seen.kind === 'username') value = normalizeUsername(written);
  else value = nameKey(written) || null;
  if (!value) return null;
  return { platform: seen.platform.toLowerCase(), kind: seen.kind, value: value.slice(0, 160), display };
}

// Which handle names a person best: their card, then how the user saved them, then what the app shows
const NAME_RANK: Record<string, number> = { contacts: 0, ava: 1, whatsapp: 2, imessage: 2 };
const KIND_RANK: Record<HandleKind, number> = { name: 0, username: 1, email: 2, phone: 3 };

export class Records {
  constructor(private readonly db: Db) {}

  person(id: number): PersonRow | undefined {
    return this.db.get<PersonRow>('SELECT * FROM people WHERE id = ?', id);
  }

  handle(id: number): HandleRow | undefined {
    return this.db.get<HandleRow>('SELECT * FROM handles WHERE id = ?', id);
  }

  handlesOf(personId: number): HandleRow[] {
    return this.db.all<HandleRow>('SELECT * FROM handles WHERE person_id = ? ORDER BY id', personId);
  }

  /**
   * The row for a handle. A name can be several people's: with `personId` it is that person's own, without it the
   * first one known (a chat's title and a sender's name are all an app gives).
   */
  findHandle(handle: Pick<NormalHandle, 'platform' | 'kind' | 'value'>, personId?: number): HandleRow | undefined {
    if (handle.kind === 'name' && personId !== undefined) {
      return this.db.get<HandleRow>(
        "SELECT * FROM handles WHERE platform = ? AND kind = 'name' AND value = ? AND person_id = ?",
        handle.platform,
        handle.value,
        personId,
      );
    }
    return this.db.get<HandleRow>(
      'SELECT * FROM handles WHERE platform = ? AND kind = ? AND value = ? ORDER BY id LIMIT 1',
      handle.platform,
      handle.kind,
      handle.value,
    );
  }

  /**
   * The handle's row, made if it is new (on `personId`, or on a new person). `sourceId` is remembered as having
   * shown it. `added` says it was not known before.
   */
  see(
    seen: SeenHandle,
    sourceId: number | null,
    dialCode: string | null,
    personId?: number,
  ): { handle: HandleRow; added: boolean } | null {
    const normal = normalizeHandle(seen, dialCode);
    if (!normal) return null;
    let row = this.findHandle(normal, personId);
    let added = false;
    if (!row) {
      const owner =
        personId ??
        this.db.run('INSERT INTO people (name, created_at) VALUES (?, ?)', normal.display, this.db.now()).id;
      const id = this.db.run(
        'INSERT INTO handles (person_id, platform, kind, value, display, how, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        owner,
        normal.platform,
        normal.kind,
        normal.value,
        normal.display,
        seen.how ?? 'seen',
        this.db.now(),
      ).id;
      row = this.handle(id)!;
      added = true;
      if (personId !== undefined) this.rename(personId);
    }
    if (sourceId !== null) {
      this.db.run('INSERT OR IGNORE INTO handle_sources (handle_id, source_id) VALUES (?, ?)', row.id, sourceId);
    }
    return { handle: row, added };
  }

  /** Whether the user said some handle of one is not the same person as some handle of the other. */
  apart(a: number, b: number): boolean {
    const row = this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM apart
        WHERE (a IN (SELECT id FROM handles WHERE person_id = ?1) AND b IN (SELECT id FROM handles WHERE person_id = ?2))
           OR (a IN (SELECT id FROM handles WHERE person_id = ?2) AND b IN (SELECT id FROM handles WHERE person_id = ?1))`,
      a,
      b,
    );
    return (row?.n ?? 0) > 0;
  }

  keepApart(handleA: number, handleB: number): void {
    const [a, b] = handleA < handleB ? [handleA, handleB] : [handleB, handleA];
    this.db.run('INSERT OR IGNORE INTO apart (a, b, at) VALUES (?, ?, ?)', a, b, this.db.now());
  }

  /**
   * Two people become one: the one with more to lose is kept (the user's own settings, then the older row). Returns
   * the kept id, or null when the user said they are apart.
   */
  merge(a: number, b: number, signals: string[], by: 'twin' | 'user'): number | null {
    if (a === b) return a;
    const first = this.person(a);
    const second = this.person(b);
    if (!first || !second) return null;
    if (this.apart(a, b)) return null;
    const weight = (person: PersonRow) =>
      (person.name_by === 'user' ? 4 : 0) + (person.grp_by === 'user' ? 2 : 0) + (person.ava_id ? 1 : 0);
    const [kept, dropped] =
      weight(second) > weight(first) || (weight(second) === weight(first) && second.id < first.id)
        ? [second, first]
        : [first, second];
    return this.db.tx(() => {
      const moved = this.handlesOf(dropped.id).map(handle => handle.id);
      // A name both were known by is kept once: what hung on the other copy moves to it
      const names = this.handlesOf(kept.id).filter(handle => handle.kind === 'name');
      for (const handle of this.handlesOf(dropped.id)) {
        const twin =
          handle.kind === 'name'
            ? names.find(own => own.platform === handle.platform && own.value === handle.value)
            : undefined;
        if (!twin) continue;
        this.db.run('UPDATE conversations SET handle_id = ? WHERE handle_id = ?', twin.id, handle.id);
        this.db.run('UPDATE messages SET handle_id = ? WHERE handle_id = ?', twin.id, handle.id);
        this.db.run('UPDATE OR IGNORE handle_sources SET handle_id = ? WHERE handle_id = ?', twin.id, handle.id);
        this.db.run('DELETE FROM handle_sources WHERE handle_id = ?', handle.id);
        // "Not the same person as …" said of this copy of the name holds for the one kept
        this.db.run('UPDATE OR IGNORE apart SET a = ? WHERE a = ?', twin.id, handle.id);
        this.db.run('UPDATE OR IGNORE apart SET b = ? WHERE b = ?', twin.id, handle.id);
        this.db.run('DELETE FROM apart WHERE a = ?1 OR b = ?1', handle.id);
        this.db.run('DELETE FROM handles WHERE id = ?', handle.id);
      }
      this.db.run('UPDATE handles SET person_id = ? WHERE person_id = ?', kept.id, dropped.id);
      for (const table of ['pairs', 'drafts', 'feedback', 'quiz_rounds']) {
        this.db.run(`UPDATE ${table} SET person_id = ? WHERE person_id = ?`, kept.id, dropped.id);
      }
      const hints = [...new Set([...parseHints(kept.hints), ...parseHints(dropped.hints)])];
      // The user's own "never" outweighs one that only covers an open question
      const never =
        kept.never === NEVER_SAID || dropped.never === NEVER_SAID ? NEVER_SAID : kept.never || dropped.never;
      this.db.run(
        'UPDATE people SET never = ?, ava_id = ?, hints = ?, grp = ?, grp_by = ? WHERE id = ?',
        never,
        kept.ava_id ?? dropped.ava_id,
        JSON.stringify(hints),
        kept.grp_by === 'user' || dropped.grp_by !== 'user' ? kept.grp : dropped.grp,
        kept.grp_by === 'user' || dropped.grp_by === 'user' ? 'user' : 'twin',
        kept.id,
      );
      // A question the linker worked out is worked out again for the one kept. One asked on a fact (a number, an
      // address or an account two cards share; an account two people both called theirs) is not: it moves to the
      // one kept, so it is not asked again as if new, and a card read again finds its person by it
      for (const link of this.db.all<{ id: number; a: number; b: number; signals: string }>(
        "SELECT id, a, b, signals FROM links WHERE (a = ?1 OR b = ?1) AND state = 'open'",
        dropped.id,
      )) {
        const other = link.a === dropped.id ? link.b : link.a;
        const [low, high] = kept.id < other ? [kept.id, other] : [other, kept.id];
        const moves =
          ASKED_ON_A_FACT.test(link.signals) &&
          other !== kept.id &&
          !this.apart(kept.id, other) &&
          this.db.get('SELECT id FROM links WHERE a = ? AND b = ?', low, high) === undefined;
        if (moves) this.db.run('UPDATE links SET a = ?, b = ? WHERE id = ?', low, high, link.id);
        else this.db.run('DELETE FROM links WHERE id = ?', link.id);
      }
      // The user's rules for the one that went are rules for this person
      this.db.run('UPDATE style_rules SET scope = ? WHERE scope = ?', `person:${kept.id}`, `person:${dropped.id}`);
      // "Never write as me to them" covers what was kept of either
      if (never === NEVER_SAID) this.forgetPerson(kept.id, false);
      this.db.run('DELETE FROM people WHERE id = ?', dropped.id);
      this.db.run(
        'INSERT INTO merges (kept, dropped, handles, signals, by, at) VALUES (?, ?, ?, ?, ?, ?)',
        kept.id,
        dropped.id,
        JSON.stringify(moved),
        JSON.stringify(signals),
        by,
        this.db.now(),
      );
      this.rename(kept.id);
      return kept.id;
    });
  }

  /**
   * "Never write as me" said of one account covers a same-named account on that app only while the question about
   * the two is open (docs/twin/data-model.md, `people.never`). Lifts the cover from everyone it no longer holds
   * for: the user said they are two people, took the "never" back, or the other account is gone. Returns how many.
   *
   * "Same-named" is read from the handles (one name on one app, held by both), never from why the question was
   * asked: the linker keeps only its strongest reason, which is another one when the name is also known elsewhere.
   */
  uncover(): number {
    return this.db.run(
      `UPDATE people SET never = 0
        WHERE never = ${NEVER_COVERED} AND NOT EXISTS (
          SELECT 1 FROM links l JOIN people o ON o.id = CASE WHEN l.a = people.id THEN l.b ELSE l.a END
           WHERE (l.a = people.id OR l.b = people.id) AND l.state = 'open' AND o.never = ${NEVER_SAID}
             AND EXISTS (${SHARED_NAME('people.id', 'o.id')}))`,
    ).changes;
  }

  /** Everyone with an open question about this person who goes by the same name on the same app. */
  sameNamed(id: number): number[] {
    return this.db
      .all<{ id: number }>(
        `SELECT o.id FROM links l JOIN people o ON o.id = CASE WHEN l.a = ?1 THEN l.b ELSE l.a END
          WHERE (l.a = ?1 OR l.b = ?1) AND l.state = 'open' AND EXISTS (${SHARED_NAME('?1', 'o.id')})`,
        id,
      )
      .map(row => row.id);
  }

  /** Asks the user whether two people are one, with the reason; never twice, and never once they answered. */
  ask(a: number, b: number, rule: string): void {
    if (a === b || this.apart(a, b)) return;
    const [low, high] = a < b ? [a, b] : [b, a];
    this.db.run(
      `INSERT INTO links (a, b, score, signals, state, at) VALUES (?, ?, 0.5, ?, 'open', ?) ON CONFLICT(a, b) DO NOTHING`,
      low,
      high,
      JSON.stringify([{ rule, weight: 0.5 }]),
      this.db.now(),
    );
  }

  /** The best name the handles give, unless the user named the person. */
  rename(personId: number): void {
    const person = this.person(personId);
    if (!person || person.name_by === 'user') return;
    const best = this.handlesOf(personId).sort(
      (a, b) =>
        KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
        (NAME_RANK[a.platform] ?? 5) - (NAME_RANK[b.platform] ?? 5) ||
        a.id - b.id,
    )[0];
    if (best && best.display !== person.name) {
      this.db.run('UPDATE people SET name = ? WHERE id = ?', best.display, personId);
    }
  }

  /** People left with no handle, and what was kept about them, are removed. */
  dropEmptyPeople(): number {
    const empty = this.db.all<{ id: number }>(
      'SELECT id FROM people WHERE id NOT IN (SELECT DISTINCT person_id FROM handles)',
    );
    for (const { id } of empty) this.forgetPerson(id, true);
    return empty.length;
  }

  /** What was learned about one person: pairs, drafts, feedback, quiz rounds; with `row`, the person too. */
  forgetPerson(id: number, row: boolean): void {
    for (const table of ['pairs', 'drafts', 'feedback', 'quiz_rounds']) {
      this.db.run(`DELETE FROM ${table} WHERE person_id = ?`, id);
    }
    if (row) {
      this.db.run('DELETE FROM style_rules WHERE scope = ?', `person:${id}`);
      this.db.run('DELETE FROM style_cards WHERE scope = ?', `person:${id}`);
      this.db.run('DELETE FROM links WHERE a = ?1 OR b = ?1', id);
      this.db.run('DELETE FROM people WHERE id = ?', id);
    }
  }
}

export function parseHints(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((hint): hint is string => typeof hint === 'string') : [];
  } catch {
    return [];
  }
}
