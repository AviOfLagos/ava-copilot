import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AvaConnector } from '@src/shared/lib/protocol/companion';
import type { AvaConnectorsState } from '../ava-connectors';

// base.ts reads globalThis.chrome when it is imported, so the stand-in must exist before the import
vi.hoisted(() => {
  const data: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in data).map(k => [k, data[k]])),
        set: async (items: Record<string, unknown>) => Object.assign(data, items),
        onChanged: { addListener: () => undefined },
      },
    },
    i18n: { getMessage: (key: string) => key },
  });
});

const { AviCopilotDb, effectiveToolPolicy } = await import('@extension/storage');
const { ConnectorStore } = await import('../../integrations/store');
const { avaIdOf, forgetAvaConnectors, syncAvaConnectors } = await import('../ava-connectors');
const { buildConnectionsMirror } = await import('../connections-sync');
type State = AvaConnectorsState;

// A made-up service: the repo is public
const tool = (name: string, askFirst: boolean, description = `Does ${name}`, hash = `h-${name}`) => ({
  name,
  title: null,
  description,
  inputSchema: { type: 'object' },
  askFirst,
  hash,
});
const notes = (over: Partial<AvaConnector> = {}): AvaConnector => ({
  id: 'c1',
  name: 'Notes',
  status: 'connected',
  lastError: null,
  tools: [tool('search', false), tool('create', true)],
  ...over,
});

let store: InstanceType<typeof ConnectorStore>;
let state: State;
let offered: AvaConnector[];
const sync = () =>
  syncAvaConnectors({
    fetch: async () => offered,
    store,
    workspaceIds: async () => ['w1', 'w2'],
    getState: async () => state,
    setState: async next => void (state = next),
    now: () => 1000,
  });
const policies = async () => {
  const record = (await store.get('ava-c1'))!;
  const prints = await store.fingerprints('ava-c1');
  return Object.fromEntries(prints.map(print => [print.tool, effectiveToolPolicy(record, print)]));
};

beforeEach(() => {
  store = new ConnectorStore(new AviCopilotDb(`ava-connectors-${crypto.randomUUID()}`));
  state = { seen: [] };
  offered = [notes()];
});

describe('the Ava app’s connectors in the extension', () => {
  it('arrive with his choices from the app, in every workspace, with no address or secret', async () => {
    await sync();
    const record = (await store.get('ava-c1'))!;
    expect(record).toMatchObject({
      kind: 'companion',
      url: null,
      authKind: 'none',
      secretRef: null,
      status: 'connected',
      workspaceIds: ['w1', 'w2'],
    });
    expect(avaIdOf(record)).toBe('c1');
    expect(await policies()).toEqual({ search: 'read', create: 'approve' });
  });

  it('keeps a choice he made here, but never lets one that asks first in the app run without asking', async () => {
    await sync();
    const prints = await store.fingerprints('ava-c1');
    const search = prints.find(print => print.tool === 'search')!;
    await store.approveTools('ava-c1', [{ tool: 'search', hash: search.hash, policy: 'off' }]);
    const create = prints.find(print => print.tool === 'create')!;
    await store.approveTools('ava-c1', [{ tool: 'create', hash: create.hash, policy: 'read' }]);
    await sync();
    expect(await policies()).toEqual({ search: 'off', create: 'approve' });
  });

  it('follows the app: a tool turned off there goes, states are said in words, and his switch here stays', async () => {
    await sync();
    offered = [notes({ tools: [tool('search', false)] })];
    await sync();
    expect((await store.fingerprints('ava-c1')).find(print => print.tool === 'create')?.missing).toBe(true);
    expect((await policies()).create).toBe('off');

    offered = [notes({ status: 'needs_auth', tools: [] })];
    await sync();
    expect(await store.get('ava-c1')).toMatchObject({ status: 'error', lastError: 'Sign in to it in the Ava app.' });

    await store.update('ava-c1', { status: 'disabled' });
    offered = [notes()];
    await sync();
    expect((await store.get('ava-c1'))?.status).toBe('disabled');
  });

  it('removes one the app removed, and one he removed here stays away', async () => {
    await sync();
    await store.remove('ava-c1');
    await sync();
    expect(await store.get('ava-c1')).toBeUndefined();

    offered = [];
    await sync();
    expect(state.seen).toEqual([]);
    offered = [notes({ id: 'c2' })];
    await sync();
    expect(await store.get('ava-c2')).toBeDefined();
    offered = [];
    await sync();
    expect(await store.get('ava-c2')).toBeUndefined();
  });

  it('leaves the browser’s own connectors alone, and does not send the app’s back to it', async () => {
    const now = 1;
    await store.put({
      id: 'own',
      name: 'Mine',
      kind: 'mcp_http',
      url: 'https://mcp.example.com/mcp',
      authKind: 'none',
      secretRef: null,
      workspaceIds: [],
      status: 'connected',
      toolPolicy: {},
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    await sync();
    offered = [];
    await sync();
    expect(await store.get('own')).toBeDefined();

    offered = [notes()];
    await sync();
    const mirror = buildConnectionsMirror({
      connectors: await store.list(),
      fingerprints: [],
      calendar: { macEnabled: false, macCalendarIds: null, icsUrl: '', reminders: false, remindMinutes: 10 } as never,
      obsidian: { source: 'none', vaultId: null, name: null, readNotes: false } as never,
      obsidianSync: { lastSyncAt: null, lastError: null } as never,
      now: 1,
    });
    expect(mirror.connectors.map(item => item.id)).toEqual(['own']);
  });

  it('changes nothing while the app is still connecting', async () => {
    offered = [notes({ status: 'connecting', tools: [] })];
    await sync();
    expect(await store.get('ava-c1')).toMatchObject({ status: 'error', lastError: 'Ava is connecting to it.' });
    expect(await store.fingerprints('ava-c1')).toEqual([]);
  });

  it('keeps off as off when a tool he turned off changes in the app, and takes the app’s choice only for new tools', async () => {
    await sync();
    const search = (await store.fingerprints('ava-c1')).find(print => print.tool === 'search')!;
    await store.approveTools('ava-c1', [{ tool: 'search', hash: search.hash, policy: 'off' }]);
    // search changes (new description) and a new tool arrives that asks first in the app
    offered = [
      notes({ tools: [tool('search', false, 'Does search, better'), tool('create', true), tool('share', true)] }),
    ];
    await sync();
    expect(await policies()).toEqual({ search: 'off', create: 'approve', share: 'approve' });
    // Approved again under his own choice: it is off because he chose that, not because it waits to be looked at
    expect((await store.fingerprints('ava-c1')).find(print => print.tool === 'search')?.approved).toBe(true);
  });

  it('takes the stricter of his choice and the app’s for a tool that changed', async () => {
    await sync();
    offered = [notes({ tools: [tool('search', true, 'Does search, now writing'), tool('create', true)] })];
    await sync();
    expect((await policies()).search).toBe('approve');
  });

  it('keeps his Disable and never loosens his choice, deciding inside the store', async () => {
    await sync();
    await store.update('ava-c1', { status: 'disabled' });
    // The tick read the record before he pressed Disable: both writes still keep it
    await store.updateAppState('ava-c1', { status: 'error', lastError: 'Turned off in the Ava app.' });
    expect((await store.get('ava-c1'))?.status).toBe('disabled');
    offered = [notes()];
    await sync();
    expect((await store.get('ava-c1'))?.status).toBe('disabled');

    // His read -> off between the app asking for the stricter choice and the write: stays off
    const create = (await store.fingerprints('ava-c1')).find(print => print.tool === 'create')!;
    await store.approveTools('ava-c1', [{ tool: 'create', hash: create.hash, policy: 'off' }]);
    await sync();
    expect((await store.get('ava-c1'))?.toolPolicy.create).toBe('off');
  });

  it('keeps the app’s hash of each tool for the call, and drops it with the connector', async () => {
    await sync();
    expect(state.hashes).toEqual({ 'ava-c1:search': 'h-search', 'ava-c1:create': 'h-create' });
    offered = [];
    await sync();
    expect(state.hashes).toEqual({});
  });

  it('removes the app’s connectors, and only those, when the browser is no longer paired', async () => {
    await store.put({
      id: 'own',
      name: 'Mine',
      kind: 'mcp_http',
      url: 'https://mcp.example.com/mcp',
      authKind: 'none',
      secretRef: null,
      workspaceIds: [],
      status: 'connected',
      toolPolicy: {},
      lastError: null,
      createdAt: 1,
      updatedAt: 1,
    });
    await sync();
    await forgetAvaConnectors({ store, getState: async () => state, setState: async next => void (state = next) });
    expect((await store.list()).map(record => record.id)).toEqual(['own']);
    expect(state).toEqual({ seen: [], hashes: {} });
  });
});

describe('The do-not-write list given to Ava Brain (#79)', () => {
  type Cursor = { at: number; email: string };

  it('sends only what was added since the last time, a batch at a time, never skipping entries that share a time', async () => {
    const { mailStopsAfter, pushMailStops } = await import('../ava-connectors');
    // 502 entries, the last four sharing one time across the batch boundary
    const rows = Array.from({ length: 502 }, (_, n) => ({
      email: `person${String(n).padStart(3, '0')}@example.com`,
      why: 'unsubscribed' as const,
      at: Math.min(n, 498),
    }));
    let since: Cursor = { at: 0, email: '' };
    const sent: string[][] = [];
    const deps = {
      since: async () => since,
      newer: async (after: Cursor, limit: number) => mailStopsAfter(rows, after, limit),
      send: async (request: { stops: { address: string }[] }) => void sent.push(request.stops.map(s => s.address)),
      done: async (cursor: Cursor) => void (since = cursor),
    };
    await pushMailStops(deps);
    expect(sent[0]).toHaveLength(500);
    await pushMailStops(deps);
    expect(sent[1]).toEqual(['person500@example.com', 'person501@example.com']);
    await pushMailStops(deps);
    expect(sent).toHaveLength(2);
    expect(new Set(sent.flat()).size).toBe(502);
  });

  it('keeps its place when Ava Brain could not take them', async () => {
    const { pushMailStops } = await import('../ava-connectors');
    let since: Cursor = { at: 0, email: '' };
    const deps = {
      since: async () => since,
      newer: async () => [{ email: 'ada@example.com', why: 'replied' as const, at: 5 }],
      send: async () => {
        throw new Error('not paired');
      },
      done: async (cursor: Cursor) => void (since = cursor),
    };
    await expect(pushMailStops(deps)).rejects.toThrow('not paired');
    expect(since).toEqual({ at: 0, email: '' });
  });
});
