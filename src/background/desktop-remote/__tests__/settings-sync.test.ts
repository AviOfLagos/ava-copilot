import { describe, expect, it } from 'vitest';
import type {
  SettingsRecord,
  SettingsRecordName,
  SettingsSyncReply,
  SettingsSyncRequest,
} from '@src/shared/lib/protocol/companion';
import { SETTINGS_RECORDS, SETTINGS_RECORDS_ADDED_LATER, mergeMemory } from '@src/shared/lib/protocol/companion';
import { DEFAULT_SETTINGS_SYNC_STATE, SETTINGS_LATER_RETRY_MS, SETTINGS_PULL_MS, SettingsSync } from '../settings-sync';
import type { SettingsSyncState } from '../settings-sync';

type Value = Record<string, unknown>;

/** Ava Brain's rule (companion/src/settings): the newer write wins, every write gets the next number. */
function fakeBrain() {
  const rows = new Map<SettingsRecordName, SettingsRecord & { seq: number }>();
  let seq = 0;
  const requests: SettingsSyncRequest[] = [];
  const keep = (record: SettingsRecord) => rows.set(record.name, { ...record, seq: (seq += 1) });
  return {
    requests,
    rows,
    reset() {
      seq = 0;
    },
    // His click in the Ava window
    change(name: SettingsRecordName, changes: Value, at: number) {
      const current = rows.get(name)!;
      keep({ name, value: { ...current.value, ...changes }, updatedAt: Math.max(at, current.updatedAt + 1) });
    },
    async sync(request: SettingsSyncRequest): Promise<SettingsSyncReply> {
      requests.push(request);
      const lost: SettingsRecord[] = [];
      for (const record of request.records) {
        const current = rows.get(record.name);
        if (current && record.name === 'about-you') {
          // His memory is merged fact by fact (companion/src/settings/store.ts)
          const value = mergeMemory(current.value, record.value, record.updatedAt > current.updatedAt);
          keep({ name: record.name, value, updatedAt: Math.max(record.updatedAt, current.updatedAt + 1) });
        } else if (current && record.updatedAt <= current.updatedAt) lost.push(current);
        else keep(record);
      }
      const changed = [...rows.values()].filter(row => row.seq > request.since).sort((a, b) => a.seq - b.seq);
      const reply = [...changed, ...lost.filter(row => !changed.some(item => item.name === row.name))];
      return { records: reply.map(({ name, value, updatedAt }) => ({ name, value, updatedAt })), cursor: seq };
    },
  };
}

function setup(local: Partial<Record<SettingsRecordName, Value>>) {
  const brain = fakeBrain();
  const store = new Map(Object.entries(local)) as Map<SettingsRecordName, Value>;
  let state: SettingsSyncState = DEFAULT_SETTINGS_SYNC_STATE;
  let now = 1000;
  const sync = new SettingsSync({
    read: async name => ({ ...(store.get(name) ?? {}) }),
    write: async (name, value) => {
      store.set(name, { ...store.get(name), ...value });
    },
    sync: request => brain.sync(request),
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    now: () => now,
  });
  return {
    brain,
    store,
    sync,
    later: (ms = SETTINGS_PULL_MS) => (now += ms),
    edit(name: SettingsRecordName, changes: Value) {
      store.set(name, { ...store.get(name), ...changes });
      sync.changed(name);
    },
  };
}

describe('SettingsSync', () => {
  it('sends every record once as never changed, then only what changed here, with the time of the tick', async () => {
    const { brain, sync, edit, later } = setup({ 'tracing-settings': { hostedEnabled: false } });
    await sync.tick();
    expect(brain.requests[0].records.map(record => [record.name, record.updatedAt])).toContainEqual([
      'tracing-settings',
      0,
    ]);
    expect(brain.requests[0].records).toHaveLength(SETTINGS_RECORDS.length);
    // Nothing changed and the pull is not due: no request
    await sync.tick();
    expect(brain.requests).toHaveLength(1);
    later(50);
    edit('tracing-settings', { hostedEnabled: true });
    later(100);
    await sync.tick();
    // Stamped when chrome.storage reported the change, not at the tick
    expect(brain.requests[1].records).toEqual([
      { name: 'tracing-settings', value: { hostedEnabled: true }, updatedAt: 1050 },
    ]);
    expect(brain.rows.get('tracing-settings')?.value).toEqual({ hostedEnabled: true });
  });

  it('takes his change in the app on the next pull, and does not send it back', async () => {
    const { brain, sync, store, later } = setup({ 'appearance-settings': { theme: 'dark', textScale: 100 } });
    await sync.tick();
    brain.change('appearance-settings', { theme: 'light' }, 2000);
    await sync.tick();
    // Not due yet
    expect(store.get('appearance-settings')).toMatchObject({ theme: 'dark' });
    later();
    await sync.tick();
    expect(store.get('appearance-settings')).toEqual({ theme: 'light', textScale: 100 });
    // chrome.storage reports our own write; its text is the one taken, so nothing goes back
    sync.changed('appearance-settings');
    later(10);
    await sync.tick();
    expect(brain.requests.at(-1)?.records).toEqual([]);
  });

  it('a record Ava Brain already had wins over a first copy, and the newer write wins after that', async () => {
    const { brain, sync, store, edit, later } = setup({ 'ava-core': { character: 'here' } });
    // From the app, or an earlier install of the extension
    await brain.sync({ records: [{ name: 'ava-core', value: { character: 'kept' }, updatedAt: 500 }], since: 0 });
    await sync.tick();
    expect(store.get('ava-core')).toEqual({ character: 'kept' });
    // Both change; his later edit here wins
    brain.change('ava-core', { character: 'app' }, 1500);
    later(1000);
    edit('ava-core', { character: 'browser' });
    await sync.tick();
    expect(brain.rows.get('ava-core')?.value).toEqual({ character: 'browser' });
    expect(store.get('ava-core')).toEqual({ character: 'browser' });
  });

  it('a change in the app between his change here and the tick is newer, and wins', async () => {
    const { brain, sync, store, edit, later } = setup({ 'ava-core': { character: 'a' } });
    await sync.tick();
    later(10);
    edit('ava-core', { character: 'browser' });
    later(10);
    brain.change('ava-core', { character: 'app' }, 1000 + 20);
    later(10);
    await sync.tick();
    expect(brain.rows.get('ava-core')?.value).toEqual({ character: 'app' });
    expect(store.get('ava-core')).toEqual({ character: 'app' });
  });

  it('merges his memory fact by fact: a fact from each side survives, a forgotten one stays forgotten', async () => {
    const fact = (id: string, updatedAt: number) => ({ id, text: id, status: 'active', updatedAt });
    const { brain, sync, store, edit, later } = setup({ 'about-you': { facts: [fact('a', 1), fact('gone', 1)] } });
    await sync.tick();
    later(10);
    // Here: a new fact, and one taken out; in the app, meanwhile, a fact of Ava Brain's own
    edit('about-you', { facts: [fact('a', 1), fact('mine', 1010)] });
    brain.change('about-you', { facts: [fact('a', 1), fact('gone', 1), fact('app', 1015)] }, 1015);
    later(10);
    await sync.tick();
    const ids = (value: Value | undefined) => ((value?.facts ?? []) as { id: string }[]).map(item => item.id).sort();
    expect(ids(brain.rows.get('about-you')?.value)).toEqual(['a', 'app', 'mine']);
    expect(ids(store.get('about-you'))).toEqual(['a', 'app', 'mine']);
    later();
    await sync.tick();
    expect(ids(brain.rows.get('about-you')?.value)).toEqual(['a', 'app', 'mine']);
  });

  it('settles after a merge of facts added on both sides, whatever their order', async () => {
    const fact = (id: string, createdAt: number) => ({
      id,
      text: id,
      status: 'active',
      createdAt,
      updatedAt: createdAt,
    });
    const { brain, sync, store, edit, later } = setup({ 'about-you': { facts: [fact('a', 1)] } });
    await sync.tick();
    later(10);
    brain.change('about-you', { facts: [fact('a', 1), fact('b1', 1012)] }, 1012);
    edit('about-you', { facts: [fact('a', 1), fact('e1', 1011)] });
    for (let i = 0; i < 4; i++) {
      later();
      await sync.tick();
    }
    const sent = brain.requests.slice(-2).flatMap(request => request.records.map(record => record.name));
    expect(sent).not.toContain('about-you');
    const ids = (value: Value | undefined) => ((value?.facts ?? []) as { id: string }[]).map(item => item.id);
    expect(ids(store.get('about-you'))).toEqual(['a', 'e1', 'b1']);
    expect(ids(brain.rows.get('about-you')?.value)).toEqual(['a', 'e1', 'b1']);
  });

  it('a fact taken out here while the sync was out does not come back from Ava Brain’s copy', async () => {
    const fact = (id: string) => ({ id, text: id, status: 'active', createdAt: 1, updatedAt: 1 });
    const { brain, sync, store, later } = setup({ 'about-you': { facts: [fact('a'), fact('x')] } });
    await sync.tick();
    later();
    // He deletes x while the next request is out: Brain's reply still has it
    const original = brain.sync;
    brain.sync = async request => {
      const reply = await original(request);
      store.set('about-you', { facts: [fact('a')] });
      sync.changed('about-you');
      return {
        ...reply,
        records: [{ name: 'about-you', value: { facts: [fact('a'), fact('x'), fact('n')] }, updatedAt: 5000 }],
      };
    };
    await sync.tick();
    brain.sync = original;
    const ids = (value: Value | undefined) => ((value?.facts ?? []) as { id: string }[]).map(item => item.id).sort();
    expect(ids(store.get('about-you'))).toEqual(['a', 'n']);
    later();
    await sync.tick();
    expect(brain.requests.at(-1)?.records.find(record => record.name === 'about-you')?.value.forgotten).toEqual([
      { id: 'x', at: expect.any(Number) },
    ]);
  });

  it('sends everything again when Ava Brain lost its copy', async () => {
    const { brain, sync, later } = setup({ 'voice-identity': { language: 'en-GB' } });
    await sync.tick();
    brain.rows.clear();
    // A new Ava Brain numbers its writes from the start
    brain.reset();
    later();
    await sync.tick();
    later();
    await sync.tick();
    expect(brain.rows.get('voice-identity')?.value).toEqual({ language: 'en-GB' });
  });

  it('never sends one browser’s own state or a field named like a secret', async () => {
    const { brain, sync } = setup({
      'tts-settings': { rate: 1.2, lastSpokenMessageId: 'm9' },
      'general-settings': { maxSteps: 10, nested: { apiKey: 'x' } },
    });
    await sync.tick();
    const sent = brain.requests[0].records;
    expect(sent.find(record => record.name === 'tts-settings')?.value).toEqual({ rate: 1.2 });
    expect(sent.some(record => record.name === 'general-settings')).toBe(false);
  });

  it('reads the records again after a failed sync', async () => {
    const brain = fakeBrain();
    let fail = true;
    const inner = new SettingsSync({
      read: async () => ({ language: 'en-GB' }),
      write: async () => undefined,
      sync: async request => {
        if (fail) throw new Error('network');
        return brain.sync(request);
      },
      getState: async () => DEFAULT_SETTINGS_SYNC_STATE,
      setState: async () => undefined,
      now: () => 0,
    });
    await expect(inner.tick()).rejects.toThrow('network');
    fail = false;
    await inner.tick();
    expect(brain.requests.at(-1)?.records).toHaveLength(SETTINGS_RECORDS.length);
  });
});

describe('an older Ava Brain', () => {
  it('gets the records it knows, and the ones added later wait until it is updated', async () => {
    const brain = fakeBrain();
    let old = true;
    let now = 0;
    const inner = new SettingsSync({
      read: async () => ({ enabled: true }),
      write: async () => undefined,
      sync: async request => {
        if (old && request.records.some(record => SETTINGS_RECORDS_ADDED_LATER.includes(record.name)))
          throw Object.assign(new Error('The request is not valid.'), { kind: 'invalid', status: 400 });
        return brain.sync(request);
      },
      getState: async () => DEFAULT_SETTINGS_SYNC_STATE,
      setState: async () => undefined,
      now: () => now,
    });
    await inner.tick();
    const known = SETTINGS_RECORDS.filter(name => !SETTINGS_RECORDS_ADDED_LATER.includes(name));
    expect(brain.requests.at(-1)?.records.map(record => record.name)).toEqual(known);
    // Not asked again on every tick, and the held records do not make it sync more often than the pull
    const before = brain.requests.length;
    now += 2000;
    await inner.tick();
    expect(brain.requests).toHaveLength(before);
    now += SETTINGS_PULL_MS;
    await inner.tick();
    expect(brain.requests).toHaveLength(before + 1);
    expect(brain.requests.at(-1)?.records).toEqual([]);
    // He updated Ava: after the wait they go
    old = false;
    now += SETTINGS_LATER_RETRY_MS;
    await inner.tick();
    expect(brain.requests.at(-1)?.records.map(record => record.name)).toEqual([...SETTINGS_RECORDS_ADDED_LATER]);
  });

  it('a refusal that is not about the records added later is not hidden', async () => {
    const inner = new SettingsSync({
      read: async () => ({ enabled: true }),
      write: async () => undefined,
      sync: async () => {
        throw new Error('network');
      },
      getState: async () => DEFAULT_SETTINGS_SYNC_STATE,
      setState: async () => undefined,
      now: () => 0,
    });
    await expect(inner.tick()).rejects.toThrow('network');
  });
});

describe('the Ava window’s voice lists', () => {
  it('are the extension’s own', async () => {
    const extension = await import('@extension/storage/lib/identity/voice');
    const window = await import('../../../../desktop/src/renderer/views/settings-voice/lists');
    expect(window.LIVE_VOICES).toEqual(extension.LIVE_VOICES);
    expect(window.VOICE_LANGUAGES).toEqual(extension.VOICE_LANGUAGES);
    expect(window.DEFAULT_LIVE_VOICE).toBe(extension.DEFAULT_LIVE_VOICE);
    expect(window.DEFAULT_VOICE_LANGUAGE).toBe(extension.DEFAULT_VOICE_LANGUAGE);
  });
});

describe('shared records', () => {
  it('keeps each browser’s running state out of what is shared', async () => {
    const { withoutLocalFields } = await import('@src/shared/lib/protocol/companion');
    const rounds = { day: '2026-12-03', ran: { pulse: 1 }, findings: { failed: [] }, checkins: {}, enabled: false };
    expect(withoutLocalFields('rounds', rounds)).toEqual({ enabled: false });
    expect(
      withoutLocalFields('brief-settings', { enabled: true, hour: 8, minute: 0, lastDay: 'x', lastThreadId: 't' }),
    ).toEqual({ enabled: true, hour: 8, minute: 0 });
    expect(
      withoutLocalFields('meeting-settings', { autoNotes: true, consentShown: true, liveEndpoint: 'ws://x' }),
    ).toEqual({
      autoNotes: true,
    });
  });
});
