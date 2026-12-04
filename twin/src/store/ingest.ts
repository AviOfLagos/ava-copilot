import { fold, nameTokens, shortHash } from '../text';
import type { SeenContact, SeenConversation, SeenMessage, Settings } from '../types';
import type { Db } from './db';
import { NEVER_COVERED, NEVER_SAID, Records, normalizeHandle, parseHints } from './records';

/**
 * What an importer or a live read saw, written into the store for one source. Seeing the same thing again adds
 * nothing: handles, conversations and messages are found by their keys.
 */

export interface IngestCounts {
  conversations: number;
  messages: number;
  mine: number;
  handles: number;
  people: number;
  skipped: number;
}

export const TEXT_MAX = 4000;
// Where a name is one the user wrote on a card, not one an app shows
const CARD_PLATFORMS = new Set(['contacts', 'ava']);
// What two differently named cards have in common, as the question's reason
const SHARED_RULE = { phone: 'shared_number', email: 'shared_email', username: 'shared_account' } as const;
const MINUTE = 60_000;

export const conversationKey = (key: string) => fold(key).replace(/\s+/g, ' ').trim().slice(0, 200);
export const textHash = (text: string) => shortHash(fold(text).replace(/\s+/g, ' ').trim());

export class Ingest {
  readonly counts: IngestCounts = { conversations: 0, messages: 0, mine: 0, handles: 0, people: 0, skipped: 0 };
  private readonly records: Records;
  private readonly conversations = new Map<string, { id: number; handleId: number | null }>();

  constructor(
    private readonly db: Db,
    private readonly sourceId: number,
    private readonly settings: Settings,
    // How fresh what is being written is: now for a live read; for an export, no later than its newest message
    private readonly asOf: number = db.now(),
  ) {
    this.records = new Records(db);
  }

  /**
   * Whether a person is already on a card under a name that is not this card's: then a number or an address the two
   * cards share (an office line, a family email) does not make them one person.
   */
  private namedOtherwise(personId: number, cardTokens: string[]): boolean {
    const names = this.records
      .handlesOf(personId)
      .filter(handle => handle.kind === 'name' && CARD_PLATFORMS.has(handle.platform))
      .map(handle => nameTokens(handle.display));
    if (!names.length || !cardTokens.length) return false;
    const within = (one: string[], other: string[]) => one.every(token => other.includes(token));
    // "Ada" and "Ada Obi" are one card written twice. A first name alone says nothing: "Uncle Tunde" and "Uncle
    // Bayo", "Ada Obi" and "Ada Eze" on one line are two people, and so, until the user says, are any other two
    return names.every(tokens => !within(tokens, cardTokens) && !within(cardTokens, tokens));
  }

  /** A contact card: its handles are one person. Returns the person, or null when the card held nothing usable. */
  contact(contact: SeenContact): number | null {
    const platform = (contact.platform ?? 'contacts').toLowerCase();
    const cardTokens = contact.name ? nameTokens(contact.name) : [];
    let personId: number | null = contact.hostId
      ? (this.db.get<{ id: number }>('SELECT id FROM people WHERE ava_id = ?', contact.hostId)?.id ?? null)
      : null;
    // Numbers, addresses and usernames first: they say who the card is. One that is already on a card under another
    // name stays where it is, and the user is asked: shared lines are common, and a wrong join mixes two chats
    const shared: { owner: number; rule: string }[] = [];
    const own: SeenContact['handles'] = [];
    for (const item of contact.handles) {
      const normal = normalizeHandle(item, this.settings.dialCode);
      if (!normal) continue;
      const known = this.records.findHandle(normal);
      if (
        known &&
        known.person_id !== personId &&
        normal.kind !== 'name' &&
        this.namedOtherwise(known.person_id, cardTokens)
      ) {
        shared.push({ owner: known.person_id, rule: SHARED_RULE[normal.kind] });
      } else own.push(item);
    }
    if (personId === null && shared.length && contact.name) {
      // Read before: the person this card made then, known by the question it left
      const nameValue = normalizeHandle({ platform, kind: 'name', value: contact.name }, null)?.value ?? '';
      const owner = shared[0].owner;
      const before = this.db
        .all<{ id: number }>(
          `SELECT DISTINCT person_id AS id FROM handles
            WHERE platform = ? AND kind = 'name' AND value = ? AND person_id != ? ORDER BY person_id`,
          platform,
          nameValue,
          owner,
        )
        .find(
          each =>
            // The question it left, or the user's answer to it
            this.records.apart(each.id, owner) ||
            this.db.get('SELECT id FROM links WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)', each.id, owner) !==
              undefined,
        );
      personId = before?.id ?? null;
    }
    const seen = contact.name ? [...own, { platform, kind: 'name' as const, value: contact.name }] : own;
    for (const item of seen) {
      if (item.kind === 'name' && personId === null && (contact.hostId || shared.length)) {
        // The host says this is its own person, or the card's number is someone else's: a name alone must not land
        // on whoever else has that name
        personId = this.db.run(
          'INSERT INTO people (name, ava_id, created_at) VALUES (?, ?, ?)',
          item.value.trim().slice(0, 120),
          contact.hostId ?? null,
          this.db.now(),
        ).id;
      }
      const how = item.how ?? (item.kind === 'name' ? 'seen' : 'profile');
      const result = this.records.see({ ...item, how }, this.sourceId, this.settings.dialCode, personId ?? undefined);
      if (!result) continue;
      if (result.added) this.counts.handles += 1;
      const owner = result.handle.person_id;
      if (personId === null) personId = owner;
      else if (owner !== personId) {
        // The card says they are one person: merged unless the user said otherwise
        personId = this.records.merge(personId, owner, ['card'], 'twin') ?? personId;
      }
    }
    if (personId === null) return null;
    for (const each of shared) this.records.ask(personId, each.owner, each.rule);
    this.counts.people += 1;
    const person = this.records.person(personId)!;
    const hints = [...new Set([...parseHints(person.hints), ...(contact.hints ?? []).map(hint => hint.slice(0, 80))])];
    this.db.run(
      'UPDATE people SET hints = ?, ava_id = COALESCE(ava_id, ?) WHERE id = ?',
      JSON.stringify(hints.slice(0, 12)),
      contact.hostId ?? null,
      personId,
    );
    return personId;
  }

  conversation(seen: SeenConversation): number {
    const platform = seen.platform.toLowerCase();
    const key = conversationKey(seen.key);
    const cacheKey = `${platform}\n${key}`;
    const known = this.conversations.get(cacheKey);
    if (known) return known.id;
    const row = this.db.get<{ id: number; handle_id: number | null }>(
      'SELECT id, handle_id FROM conversations WHERE platform = ? AND key = ?',
      platform,
      key,
    );
    let handleId: number | null = null;
    if (!seen.group && seen.with) {
      // A name is all some apps give. When that name already stands for another chat on this app, this is another
      // account that happens to share it: a person of its own, and a question, never the same person by default
      let personId: number | undefined;
      // Whom the new person may be: asked here, whatever the linker would have compared (it skips names of two
      // letters and very common ones), so the question and the cover it holds up always come together
      let asks: number[] = [];
      const normal = normalizeHandle(seen.with, this.settings.dialCode);
      if (normal?.kind === 'name' && !row?.handle_id) {
        const taken = this.db.all<{ id: number; never: number }>(
          `SELECT DISTINCT p.id, p.never
             FROM conversations c JOIN handles h ON h.id = c.handle_id JOIN people p ON p.id = h.person_id
            WHERE c.platform = ? AND c.is_group = 0 AND c.key != ? AND h.platform = ? AND h.kind = 'name' AND h.value = ?`,
          platform,
          key,
          normal.platform,
          normal.value,
        );
        if (taken.length) {
          // "Never write as me" said of someone with this name here covers this chat too, until the user says
          // they are two people: it may well be the same person, read another way
          const made = this.db.run(
            'INSERT INTO people (name, never, created_at) VALUES (?, ?, ?)',
            normal.display,
            taken.some(owner => owner.never === NEVER_SAID) ? NEVER_COVERED : 0,
            this.db.now(),
          ).id;
          personId = made;
          asks = taken.map(owner => owner.id);
        }
      }
      if (row?.handle_id) {
        // Known chat: its person does not change; the source is noted as having shown them
        this.db.run(
          'INSERT OR IGNORE INTO handle_sources (handle_id, source_id) VALUES (?, ?)',
          row.handle_id,
          this.sourceId,
        );
      } else {
        const result = this.records.see(seen.with, this.sourceId, this.settings.dialCode, personId);
        if (result) {
          handleId = result.handle.id;
          if (result.added) this.counts.handles += 1;
          for (const owner of asks) this.records.ask(result.handle.person_id, owner, 'same_account_name');
        }
      }
    }
    let id: number;
    if (row) {
      id = row.id;
      this.db.run('UPDATE conversations SET read_at = MAX(COALESCE(read_at, 0), ?) WHERE id = ?', this.asOf, id);
      if (row.handle_id === null && handleId !== null) {
        this.db.run('UPDATE conversations SET handle_id = ? WHERE id = ?', handleId, id);
      } else handleId = row.handle_id;
    } else {
      id = this.db.run(
        `INSERT INTO conversations (source_id, platform, key, title, is_group, handle_id, read_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        this.sourceId,
        platform,
        key,
        seen.title.slice(0, 200),
        seen.group ? 1 : 0,
        handleId,
        this.asOf,
      ).id;
      this.counts.conversations += 1;
    }
    this.conversations.set(cacheKey, { id, handleId });
    return id;
  }

  /** One message of a conversation already given to `conversation`. Returns whether it was new. */
  message(seen: SeenMessage): boolean {
    const kind = seen.kind ?? 'text';
    if (kind === 'system') return false;
    const conversation = this.conversations.get(
      `${seen.platform.toLowerCase()}\n${conversationKey(seen.conversation)}`,
    );
    if (!conversation) {
      this.counts.skipped += 1;
      return false;
    }
    const text = kind === 'media' ? '' : seen.text.trim().slice(0, TEXT_MAX);
    if (kind === 'text' && !text) return false;
    let handleId: number | null = null;
    if (!seen.mine) {
      if (seen.sender) {
        const result = this.records.see(seen.sender, this.sourceId, this.settings.dialCode);
        if (result) {
          handleId = result.handle.id;
          if (result.added) this.counts.handles += 1;
        }
      }
      handleId ??= conversation.handleId;
    }
    const side = seen.mine ? 1 : 0;
    const hash = kind === 'media' ? 'media' : textHash(text);
    const timed = seen.at !== null && Number.isFinite(seen.at);
    const at = timed ? (seen.at as number) : this.db.now();
    const minute = timed ? String(Math.floor(at / MINUTE)) : 'x';
    const key = `${conversation.id}|${side}|${minute}|${hash}`;
    if (timed && seen.otherAt != null && Number.isFinite(seen.otherAt) && seen.otherAt !== at) {
      // Read before with day and month the other way round: the same message. A file that settles the order
      // corrects the stored time; one that does not leaves it
      const otherKey = `${conversation.id}|${side}|${Math.floor(seen.otherAt / MINUTE)}|${hash}`;
      const other = this.db.get<{ id: number }>('SELECT id FROM messages WHERE key = ?', otherKey);
      if (other && !this.db.get<{ id: number }>('SELECT id FROM messages WHERE key = ?', key)) {
        if (seen.atSure) this.db.run('UPDATE messages SET at = ?, key = ? WHERE id = ?', at, key, other.id);
        return false;
      }
    }
    if (timed) {
      // The same words read earlier without a time (a live read) are this message: it takes the time
      const untimed = this.db.get<{ id: number }>(
        'SELECT id FROM messages WHERE conversation_id = ? AND hash = ? AND mine = ? AND timed = 0',
        conversation.id,
        hash,
        side,
      );
      const taken = this.db.get<{ id: number }>('SELECT id FROM messages WHERE key = ?', key);
      if (untimed && !taken) {
        this.db.run('UPDATE messages SET at = ?, timed = 1, key = ? WHERE id = ?', at, key, untimed.id);
        return false;
      }
    } else {
      // Words already stored for this side of the chat are not stored a second time without a time
      const same = this.db.get<{ id: number }>(
        'SELECT id FROM messages WHERE conversation_id = ? AND hash = ? AND mine = ? LIMIT 1',
        conversation.id,
        hash,
        side,
      );
      if (same) return false;
    }
    const added = this.db.run(
      `INSERT OR IGNORE INTO messages (conversation_id, source_id, handle_id, mine, at, timed, text, kind, hash, key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      conversation.id,
      this.sourceId,
      handleId,
      side,
      at,
      timed ? 1 : 0,
      text,
      kind,
      hash,
      key,
    ).changes;
    if (!added) return false;
    this.counts.messages += 1;
    if (seen.mine) this.counts.mine += 1;
    return true;
  }
}
