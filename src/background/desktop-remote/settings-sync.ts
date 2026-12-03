import {
  MEMORY_RECORD,
  SETTINGS_RECORDS,
  SETTINGS_RECORDS_ADDED_LATER,
  forgottenBetween,
  holdsSecretField,
  memoryFingerprint,
  takeMemory,
  withoutLocalFields,
} from '@src/shared/lib/protocol/companion';
import type {
  SettingsRecord,
  SettingsRecordName,
  SettingsSyncReply,
  SettingsSyncRequest,
} from '@src/shared/lib/protocol/companion';

/**
 * One set of settings with the Ava app (docs/desktop-port.md §1): on the paired tick, the records on the list that
 * changed here go to Ava Brain, and the ones changed in the app come back. The newer write wins, per record.
 *
 * chrome.storage keeps no time of change, so a record's last sent (or taken) text is kept, and a record whose text
 * differs on a later tick was changed here, at that tick. A record seen for the first time is sent as never changed
 * (time 0): if Ava Brain already has it, from the app or an earlier install, its copy wins.
 */

export interface SettingsSyncState {
  // Ava Brain's cursor from the last reply
  cursor: number;
  // Per record: its text as last sent or taken, and the time of that write
  records: Partial<Record<SettingsRecordName, { text: string; updatedAt: number }>>;
}

export const DEFAULT_SETTINGS_SYNC_STATE: SettingsSyncState = { cursor: 0, records: {} };

// Ava Brain is asked for the app's changes this often; a change here goes on the next tick
export const SETTINGS_PULL_MS = 5000;
// An Ava Brain that refused the records added later is asked about them again after this long (he may update Ava)
export const SETTINGS_LATER_RETRY_MS = 10 * 60_000;
const LATER = new Set<SettingsRecordName>(SETTINGS_RECORDS_ADDED_LATER);

export interface SettingsSyncDeps {
  read: (name: SettingsRecordName) => Promise<Record<string, unknown>>;
  // Takes the app's record over the one here (the store repairs what it does not know)
  write: (name: SettingsRecordName, value: Record<string, unknown>) => Promise<void>;
  sync: (request: SettingsSyncRequest) => Promise<SettingsSyncReply>;
  // His memory taken from Ava Brain in one step with the store's other changes (no save of his in between is lost);
  // returns the record as kept. Without it: read, merge, write.
  takeMemory?: (
    incoming: Record<string, unknown>,
    incomingNewer: boolean,
    baseline: Record<string, unknown> | null,
    now: number,
  ) => Promise<Record<string, unknown>>;
  getState: () => Promise<SettingsSyncState>;
  setState: (state: SettingsSyncState) => Promise<void>;
  now: () => number;
  warn?: (message: string) => void;
}

export class SettingsSync {
  // Every record is read on the first tick after the worker starts; then only the ones chrome.storage says changed,
  // with when it said so (null: not known, the tick's time is used)
  private dirty = new Map<SettingsRecordName, number | null>(SETTINGS_RECORDS.map(name => [name, null]));
  private lastAt = -Infinity;
  private running: Promise<void> | null = null;
  // Until then, the records added later are not sent: an older Ava Brain refused them
  private laterHeldUntil = 0;

  constructor(private readonly deps: SettingsSyncDeps) {}

  /** chrome.storage changed this key (here, or by a write of ours). */
  changed(key: string): void {
    // The time of the change, not of the tick: a change in the app between the two is newer and wins
    if ((SETTINGS_RECORDS as readonly string[]).includes(key))
      this.dirty.set(key as SettingsRecordName, this.deps.now());
  }

  /** One sync, when something changed here or the pull is due; one at a time. */
  tick(): Promise<void> {
    if (this.running) return this.running;
    const now = this.deps.now();
    // Records held back from an older Ava Brain do not count as a change to send
    const waiting = [...this.dirty.keys()].some(name => !(now < this.laterHeldUntil && LATER.has(name)));
    if (!waiting && now - this.lastAt < SETTINGS_PULL_MS) return Promise.resolve();
    this.running = this.once().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async once(): Promise<void> {
    const state = await this.deps.getState();
    const now = this.deps.now();
    // Held back from an older Ava Brain that refuses them; they stay marked as changed for a later try
    const holdLater = now < this.laterHeldUntil;
    const names = [...this.dirty].filter(([name]) => !(holdLater && LATER.has(name)));
    for (const [name] of names) this.dirty.delete(name);
    const again = () => {
      for (const [name, at] of names) if (!this.dirty.has(name)) this.dirty.set(name, at);
    };
    const known = { ...state.records };
    const send: SettingsRecord[] = [];
    // His memory as this tick read it: what changed here during the request is told apart from Brain's copy
    let memoryAtStart: Record<string, unknown> | null = state.records[MEMORY_RECORD]
      ? (JSON.parse(state.records[MEMORY_RECORD]!.text) as Record<string, unknown>)
      : null;
    try {
      for (const [name, changedAt] of names) {
        const value = withoutLocalFields(name, await this.deps.read(name));
        if (holdsSecretField(value)) {
          this.deps.warn?.(`The setting ${name} holds a secret-like field, so it is not shared`);
          continue;
        }
        const text = JSON.stringify(value);
        if (name === MEMORY_RECORD) memoryAtStart = value;
        const before = known[name];
        if (before && before.text === text) continue;
        const updatedAt = before ? (changedAt ?? now) : 0;
        // His memory: the facts taken out here since the last sync go as marks, so Ava Brain's merge drops them too
        const sent =
          name === MEMORY_RECORD && before
            ? { ...value, forgotten: forgottenBetween(JSON.parse(before.text), value, changedAt ?? now) }
            : value;
        send.push({ name, value: sent, updatedAt });
        known[name] = { text, updatedAt };
      }
      let reply: SettingsSyncReply;
      try {
        reply = await this.deps.sync({ records: send, since: state.cursor });
      } catch (error) {
        const later = send.filter(record => LATER.has(record.name));
        // Ava Brain's own refusal (400), not this side failing to read its answer
        const refused =
          (error as { kind?: unknown; status?: unknown }).kind === 'invalid' &&
          (error as { status?: unknown }).status === 400;
        if (!later.length || !refused) throw error;
        // An Ava Brain from before these records refuses the whole sync: the others go alone, these wait
        this.deps.warn?.('Ava Brain is older than some shared settings; they wait until Ava is updated');
        this.laterHeldUntil = now + SETTINGS_LATER_RETRY_MS;
        for (const record of later) {
          const was = state.records[record.name];
          if (was) known[record.name] = was;
          else delete known[record.name];
          const changedAt = names.find(([name]) => name === record.name)?.[1] ?? null;
          if (!this.dirty.has(record.name)) this.dirty.set(record.name, changedAt);
        }
        const rest = send.filter(record => !LATER.has(record.name));
        reply = await this.deps.sync({ records: rest, since: state.cursor });
      }
      this.lastAt = now;
      if (reply.cursor < state.cursor) {
        // Ava Brain lost its copy (a new data folder, or paired anew): everything is sent again, as on a first sync
        this.deps.warn?.('Ava Brain no longer has the shared settings; sending them again');
        await this.deps.setState(DEFAULT_SETTINGS_SYNC_STATE);
        for (const name of SETTINGS_RECORDS) this.dirty.set(name, null);
        this.lastAt = -Infinity;
        return;
      }
      for (const record of reply.records) {
        const mine = known[record.name];
        if (record.name === MEMORY_RECORD) {
          // Merged fact by fact, whichever copy is newer: a fact of his here is never lost to Ava Brain's copy
          const newer = !mine || record.updatedAt >= mine.updatedAt;
          let kept: Record<string, unknown>;
          if (this.deps.takeMemory) {
            kept = await this.deps.takeMemory(record.value, newer, memoryAtStart, now);
          } else {
            const local = withoutLocalFields(record.name, await this.deps.read(record.name));
            await this.deps.write(record.name, takeMemory(local, record.value, newer, memoryAtStart, now));
            kept = await this.deps.read(record.name);
          }
          kept = withoutLocalFields(record.name, kept);
          const updatedAt = Math.max(record.updatedAt, mine?.updatedAt ?? 0);
          if (memoryFingerprint(kept) !== memoryFingerprint(record.value)) {
            // The two copies still differ (a fact of ours Brain lacks, or one taken out here): sent on the next tick,
            // against Brain's copy, so what was taken out here goes as a mark
            const { forgotten: _marks, ...brainCopy } = record.value;
            known[record.name] = { text: JSON.stringify(brainCopy), updatedAt };
            this.dirty.set(record.name, now);
          } else {
            known[record.name] = { text: JSON.stringify(kept), updatedAt };
          }
          continue;
        }
        if (mine && record.updatedAt < mine.updatedAt) continue;
        if (mine && JSON.stringify(record.value) === mine.text) {
          known[record.name] = { ...mine, updatedAt: record.updatedAt };
          continue;
        }
        await this.deps.write(record.name, record.value);
        // As the store keeps it, so the next tick does not take its own repair for a change of his
        const kept = withoutLocalFields(record.name, await this.deps.read(record.name));
        known[record.name] = { text: JSON.stringify(kept), updatedAt: record.updatedAt };
      }
      await this.deps.setState({ cursor: reply.cursor, records: known });
    } catch (error) {
      // Read again next time: nothing here was taken as sent
      again();
      throw error;
    }
  }
}
