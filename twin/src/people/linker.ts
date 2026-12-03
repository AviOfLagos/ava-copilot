import type { Db } from '../store/db';
import { Records } from '../store/records';
import type { HandleRow } from '../store/records';
import { jaroWinkler, nameTokens, normalizeUsername } from '../text';

/**
 * Which people are the same person (docs/twin/architecture.md, "People"). Each signal adds evidence by its weight,
 * as in record linkage; enough evidence links at once, some asks the user once, little does nothing. Only people who
 * share a name token or an identifier are compared. What the user said is apart is never linked or asked again.
 */

export const LINK_AT = 0.9;
export const ASK_AT = 0.25;
// A name token shared by more people than this says nothing
const BLOCK_MAX = 40;

// Apps that show the user's own address-book name for a saved contact
const ADDRESS_BOOK_NAMES = new Set(['whatsapp', 'imessage', 'telegram']);
const CARD_PLATFORMS = new Set(['contacts', 'ava']);

export interface Signal {
  rule: string;
  weight: number;
}

/** A plug-in point: more evidence for a pair (a photo match, mutual friends). */
export type LinkSignal = (a: PersonView, b: PersonView) => Signal | null;

export interface PersonView {
  id: number;
  handles: HandleRow[];
  // Name handles' token lists, by platform
  names: { platform: string; tokens: string[]; value: string }[];
  usernames: { platform: string; value: string }[];
  identifiers: Set<string>;
}

const combine = (signals: Signal[]) => 1 - signals.reduce((rest, signal) => rest * (1 - signal.weight), 1);

/** Whether a username is built from a name: "tunde_k", "tundekareem", "kareem.tunde" for "Tunde Kareem". */
export function usernameFromName(username: string, tokens: string[]): 'full' | 'partial' | null {
  if (tokens.length === 0) return null;
  const flat = username.replace(/[^a-z]/g, '');
  const parts = username.split(/[^a-z]+/).filter(Boolean);
  const long = tokens.filter(token => token.length >= 3);
  if (!long.length) return null;
  const inFlat = long.filter(token => flat.includes(token));
  if (long.length >= 2 && inFlat.length >= 2) return 'full';
  // One name alone counts only when it is the given name: a shared surname is a family, not a person
  const first = long.find(
    token => token === tokens[0] && (parts.includes(token) || flat.startsWith(token) || flat.endsWith(token)),
  );
  if (!first) return null;
  // One name in full and the rest as initials ("tunde_k") is still most of the name
  const rest = tokens.filter(token => token !== first);
  const initials =
    rest.length > 0 && rest.every(token => parts.some(part => part.length <= 2 && part.startsWith(token[0])));
  return initials ? 'full' : 'partial';
}

export class Linker {
  private readonly records: Records;
  private readonly extra: LinkSignal[] = [];

  constructor(private readonly db: Db) {
    this.records = new Records(db);
  }

  register(signal: LinkSignal): void {
    this.extra.push(signal);
  }

  private views(): Map<number, PersonView> {
    const views = new Map<number, PersonView>();
    for (const handle of this.db.all<HandleRow>('SELECT * FROM handles ORDER BY id')) {
      let view = views.get(handle.person_id);
      if (!view) {
        view = { id: handle.person_id, handles: [], names: [], usernames: [], identifiers: new Set() };
        views.set(handle.person_id, view);
      }
      view.handles.push(handle);
      if (handle.kind === 'name')
        view.names.push({ platform: handle.platform, tokens: nameTokens(handle.display), value: handle.value });
      else if (handle.kind === 'username') view.usernames.push({ platform: handle.platform, value: handle.value });
      else view.identifiers.add(`${handle.kind}:${handle.value}`);
    }
    return views;
  }

  /** The evidence that two people are one. */
  signals(a: PersonView, b: PersonView, nameCount: Map<string, number>, firstCount: Map<string, number>): Signal[] {
    const signals: Signal[] = [];
    for (const identifier of a.identifiers) {
      if (b.identifiers.has(identifier)) {
        signals.push({ rule: identifier.startsWith('phone') ? 'same_phone' : 'same_email', weight: 1 });
        break;
      }
    }
    // The same username on the same app is the same account, however it was learned
    if (
      a.usernames.some(one => b.usernames.some(other => one.platform === other.platform && one.value === other.value))
    ) {
      signals.push({ rule: 'same_username', weight: 1 });
    }
    const namePairs: { one: PersonView['names'][number]; other: PersonView['names'][number] }[] = [];
    for (const one of a.names) for (const other of b.names) namePairs.push({ one, other });
    let best: Signal | null = null;
    const consider = (signal: Signal) => {
      if (!best || signal.weight > best.weight) best = signal;
    };
    // Two different names in one place (two cards, two chats on one app) are two people there: a likeness between
    // one's name on one app and the other's on another says nothing more
    const sameApp = namePairs.filter(({ one, other }) => one.platform === other.platform);
    const clash = sameApp.length > 0 && sameApp.every(({ one, other }) => one.value !== other.value);
    for (const { one, other } of namePairs) {
      if (clash) break;
      if (one.platform === other.platform) {
        // Two cards saved under one name are often one person with an old and a new number: asked, never assumed
        if (CARD_PLATFORMS.has(one.platform) && one.value && one.value === other.value)
          consider({ rule: 'same_card_name', weight: 0.5 });
        // Two accounts on one app under one name may be an old account and a new one: asked too
        else if (one.value && one.value === other.value) consider({ rule: 'same_account_name', weight: 0.35 });
        // Two accounts on one app with their own names are two accounts
        continue;
      }
      if (!one.value || !other.value) continue;
      const unique =
        (nameCount.get(`${one.platform}\n${one.value}`) ?? 0) === 1 &&
        (nameCount.get(`${other.platform}\n${other.value}`) ?? 0) === 1;
      if (one.value === other.value) {
        // Only the phone's own contacts are where such an app takes its names from; the host's people are not
        const book =
          (ADDRESS_BOOK_NAMES.has(one.platform) && other.platform === 'contacts') ||
          (ADDRESS_BOOK_NAMES.has(other.platform) && one.platform === 'contacts');
        const cards = CARD_PLATFORMS.has(one.platform) && CARD_PLATFORMS.has(other.platform);
        // A chat's title is the name on the contact's card: the same words, held by one card and one chat
        if (book && unique) consider({ rule: 'saved_name', weight: 0.93 });
        // Two cards (his contacts and Ava's People) under one name: likely, never certain
        else if (cards) consider({ rule: 'same_card_name', weight: one.tokens.length >= 2 && unique ? 0.6 : 0.5 });
        else if (one.tokens.length >= 2) consider({ rule: 'same_full_name', weight: unique ? 0.6 : 0.4 });
        else if (unique) consider({ rule: 'same_first_name', weight: 0.3 });
      } else if (one.tokens.length >= 2 && other.tokens.length >= 2) {
        if (jaroWinkler(one.value, other.value) >= 0.94) consider({ rule: 'similar_name', weight: 0.45 });
        else if (
          one.tokens.every(token => other.tokens.includes(token)) ||
          other.tokens.every(token => one.tokens.includes(token))
        ) {
          consider({ rule: 'name_within_name', weight: 0.4 });
        }
      } else {
        // A first name against a full name: only when that first name is one person's on each side
        const [short, long] = one.tokens.length <= other.tokens.length ? [one, other] : [other, one];
        if (short.tokens.length === 1 && long.tokens[0] === short.tokens[0]) {
          const lonely =
            (firstCount.get(`${short.platform}\n${short.tokens[0]}`) ?? 0) === 1 &&
            (firstCount.get(`${long.platform}\n${long.tokens[0]}`) ?? 0) === 1;
          if (lonely) consider({ rule: 'same_first_name', weight: 0.3 });
        }
      }
    }
    if (best) signals.push(best);
    let handleBest: Signal | null = null;
    const usernamePairs: [PersonView, PersonView][] = [
      [a, b],
      [b, a],
    ];
    for (const [withUsername, withName] of usernamePairs) {
      for (const username of withUsername.usernames) {
        for (const name of withName.names) {
          // Someone who has their own name on that app, or the other their own username on this one, is another account
          if (withUsername.names.some(own => own.platform === name.platform)) continue;
          if (withName.usernames.some(own => own.platform === username.platform)) continue;
          const built = usernameFromName(username.value, name.tokens);
          if (!built) continue;
          const lonely =
            (firstCount.get(`@${username.platform}\n${name.tokens.find(token => token.length >= 3) ?? ''}`) ?? 0) <= 1;
          const signal: Signal =
            built === 'full'
              ? { rule: 'username_from_name', weight: 0.55 }
              : { rule: 'username_has_name', weight: lonely ? 0.3 : 0.15 };
          if (!handleBest || signal.weight > handleBest.weight) handleBest = signal;
        }
      }
    }
    if (handleBest) signals.push(handleBest);
    for (const extra of this.extra) {
      const signal = extra(a, b);
      if (signal && signal.weight > 0) signals.push({ rule: signal.rule, weight: Math.min(1, signal.weight) });
    }
    return signals;
  }

  /**
   * Compares people who could be the same; links the certain ones, writes a question for the likely ones. Runs to a
   * fixed point, since a merge can make a new pair certain. Returns what it did.
   */
  run(): { linked: number; asked: number } {
    let linked = 0;
    for (let round = 0; round < 6; round += 1) {
      const merged = this.pass(true);
      linked += merged;
      if (!merged) break;
    }
    const asked = this.pass(false);
    return { linked, asked };
  }

  private pass(linking: boolean): number {
    const views = this.views();
    const nameCount = new Map<string, number>();
    const firstCount = new Map<string, number>();
    const blocks = new Map<string, Set<number>>();
    const block = (key: string, id: number) => {
      const set = blocks.get(key) ?? new Set<number>();
      set.add(id);
      blocks.set(key, set);
    };
    for (const view of views.values()) {
      for (const identifier of view.identifiers) block(`i:${identifier}`, view.id);
      for (const name of view.names) {
        nameCount.set(`${name.platform}\n${name.value}`, (nameCount.get(`${name.platform}\n${name.value}`) ?? 0) + 1);
        if (name.tokens[0])
          firstCount.set(
            `${name.platform}\n${name.tokens[0]}`,
            (firstCount.get(`${name.platform}\n${name.tokens[0]}`) ?? 0) + 1,
          );
        for (const token of name.tokens) if (token.length >= 3) block(`n:${token}`, view.id);
      }
      for (const username of view.usernames) {
        block(`u:${username.platform}:${username.value}`, view.id);
        const parts = new Set(username.value.split(/[^a-z]+/).filter(part => part.length >= 3));
        for (const part of parts) {
          block(`n:${part}`, view.id);
          firstCount.set(`@${username.platform}\n${part}`, (firstCount.get(`@${username.platform}\n${part}`) ?? 0) + 1);
        }
      }
    }
    // Usernames that run a name together ("tundekareem") share no token with it: they are matched to first names
    const firstNames = new Map<string, number[]>();
    for (const view of views.values()) {
      for (const name of view.names) {
        const first = name.tokens.find(token => token.length >= 4);
        if (first) firstNames.set(first, [...(firstNames.get(first) ?? []), view.id]);
      }
    }
    for (const view of views.values()) {
      for (const username of view.usernames) {
        const flat = normalizeUsername(username.value)?.replace(/[^a-z]/g, '') ?? '';
        for (const [first, ids] of firstNames) {
          if (ids.length > BLOCK_MAX || !flat.includes(first)) continue;
          const key = `f:${first}:${view.id}`;
          block(key, view.id);
          for (const id of ids) block(key, id);
        }
      }
    }

    const seen = new Set<string>();
    const decided = new Map<string, string>();
    for (const row of this.db.all<{ a: number; b: number; state: string }>('SELECT a, b, state FROM links')) {
      decided.set(`${row.a}:${row.b}`, row.state);
    }
    let done = 0;
    const gone = new Set<number>();
    for (const [key, members] of blocks) {
      if (members.size < 2 || (members.size > BLOCK_MAX && !key.startsWith('i:') && !key.startsWith('u:'))) continue;
      const ids = [...members].sort((x, y) => x - y);
      for (let i = 0; i < ids.length; i += 1) {
        for (let j = i + 1; j < ids.length; j += 1) {
          const pairKey = `${ids[i]}:${ids[j]}`;
          if (seen.has(pairKey) || gone.has(ids[i]) || gone.has(ids[j])) continue;
          seen.add(pairKey);
          const a = views.get(ids[i])!;
          const b = views.get(ids[j])!;
          const signals = this.signals(a, b, nameCount, firstCount);
          if (!signals.length) continue;
          const score = combine(signals);
          if (this.records.apart(a.id, b.id)) continue;
          if (linking) {
            if (score < LINK_AT) continue;
            const kept = this.records.merge(
              a.id,
              b.id,
              signals.map(signal => signal.rule),
              'twin',
            );
            if (kept === null) continue;
            gone.add(kept === a.id ? b.id : a.id);
            done += 1;
          } else if (score >= ASK_AT && score < LINK_AT) {
            if (decided.has(pairKey)) continue;
            this.db.run(
              `INSERT INTO links (a, b, score, signals, state, at) VALUES (?, ?, ?, ?, 'open', ?)
               ON CONFLICT(a, b) DO NOTHING`,
              a.id,
              b.id,
              score,
              JSON.stringify(signals),
              this.db.now(),
            );
            done += 1;
          }
        }
      }
    }
    if (linking && done) this.db.touch('pairs');
    return done;
  }
}
