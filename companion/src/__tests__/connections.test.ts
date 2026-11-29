import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CONNECTIONS_ROUTES,
  connectionsPushReplySchema,
  DESKTOP_CONNECTIONS_ROUTES,
  desktopConnectionsReplySchema,
  widensAccess,
} from '@protocol';
import type { ConnectionsMirror } from '@protocol';
import { connectorUrlProblem } from '../connections/routes';
import { ConnectionsStore } from '../connections/store';
import { startTestBrain, tempDir } from './helpers';

// Made-up connectors only: the repo is public
const HASH = 'a'.repeat(64);
const mirror = (): ConnectionsMirror => ({
  connectors: [
    {
      id: 'c1',
      name: 'Notes server',
      host: 'mcp.example.com',
      kind: 'mcp_http',
      authKind: 'oauth',
      status: 'connected',
      lastError: null,
      workspaces: 1,
      tools: [
        {
          tool: 'search',
          title: 'Search',
          description: 'Finds notes',
          hash: HASH,
          state: 'ok',
          policy: 'approve',
          readOnly: true,
        },
      ],
    },
  ],
  calendar: { macEnabled: false, macCalendarIds: null, icsSet: true, reminders: true, remindMinutes: 10 },
  obsidian: { vaultId: null, name: null, readNotes: true, lastSyncAt: null, lastError: null },
  updatedAt: 1,
});

describe('ConnectionsStore', () => {
  it('keeps the newest change per thing, merges calendar changes, and keeps what failed', () => {
    let n = 0;
    const store = new ConnectionsStore(new DatabaseSync(':memory:'), () => `id${++n}`);
    store.queue({ kind: 'connector-enabled', id: 'c1', enabled: false }, 1);
    store.queue({ kind: 'connector-enabled', id: 'c1', enabled: true }, 2);
    store.queue({ kind: 'calendar', reminders: false }, 3);
    store.queue({ kind: 'calendar', remindMinutes: 5 }, 4);
    expect(store.pending().map(item => item.change)).toEqual([
      { kind: 'connector-enabled', id: 'c1', enabled: true },
      { kind: 'calendar', reminders: false, remindMinutes: 5 },
    ]);
    store.fail([{ id: store.pending()[0].id, message: 'The server did not answer.' }], 5);
    expect(store.failed()).toEqual([{ at: 5, message: 'The server did not answer.' }]);
    expect(store.pending()).toHaveLength(1);
  });

  it('says which changes widen access', () => {
    expect(widensAccess({ kind: 'connector-add', name: 'x', url: 'https://x.example.com', authKind: 'none' })).toBe(
      true,
    );
    expect(widensAccess({ kind: 'connector-enabled', id: 'c1', enabled: false })).toBe(false);
    const tool = { kind: 'tool-policy', id: 'c1', tool: 'search', hash: HASH } as const;
    expect(widensAccess({ ...tool, policy: 'read' }, 'approve')).toBe(true);
    expect(widensAccess({ ...tool, policy: 'off' }, 'approve')).toBe(false);
    expect(widensAccess({ kind: 'obsidian', vault: null, readNotes: false })).toBe(false);
    expect(widensAccess({ kind: 'calendar', macEnabled: true })).toBe(true);
    expect(widensAccess({ kind: 'calendar', reminders: false })).toBe(false);
  });

  it('takes only an https address, or http on this Mac, with no password in it', () => {
    expect(connectorUrlProblem('https://mcp.example.com/mcp')).toBeNull();
    expect(connectorUrlProblem('http://localhost:3000/mcp')).toBeNull();
    expect(connectorUrlProblem('http://mcp.example.com/mcp')).toMatch(/https/);
    expect(connectorUrlProblem('https://me:pw@mcp.example.com')).toMatch(/password/);
    expect(connectorUrlProblem('https://mcp.example.com/mcp?api_key=x')).toMatch(/browser/);
    expect(connectorUrlProblem('https://mcp.example.com/mcp#x')).toMatch(/browser/);
  });
});

describe('Connections routes', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  let home: ReturnType<typeof tempDir> | null = null;
  afterEach(async () => {
    await test?.stop();
    home?.remove();
  });

  const desktop = async (path: string, body: unknown = {}) =>
    test.api(path, { method: 'POST', origin: null, token: test.brain.desktopToken, body: JSON.stringify(body) });
  const push = async (body: unknown) => {
    const response = await test.api(CONNECTIONS_ROUTES.push, { method: 'POST', body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    return connectionsPushReplySchema.parse(await response.json());
  };
  const read = async () =>
    desktopConnectionsReplySchema.parse(await (await desktop(DESKTOP_CONNECTIONS_ROUTES.read)).json());
  const change = (body: unknown) => desktop(DESKTOP_CONNECTIONS_ROUTES.change, body);

  it('shows the browser’s connections with what runs here, and widens access only on his second click', async () => {
    const made = tempDir();
    home = { path: realpathSync(made.path), remove: made.remove };
    const vault = join(home.path, 'Test Vault');
    mkdirSync(join(vault, '.obsidian'), { recursive: true });
    const config = join(home.path, 'obsidian.json');
    writeFileSync(config, JSON.stringify({ vaults: { v1: { path: vault, ts: 1 } } }));
    test = await startTestBrain({ home: home.path, obsidianConfig: config, obsidianSystemRoots: [] });
    await test.pair();

    const empty = await read();
    expect(empty).toMatchObject({ mirror: null, pending: [], failed: [], whatsapp: { state: expect.any(String) } });
    expect(empty.brain.version).toBeTruthy();
    const found = empty.vaults.vaults.find(item => item.name === 'Test Vault')!;
    expect(found.usable).toBe(true);

    // The extension's routes are not the window's, and the other way round
    expect((await test.api(DESKTOP_CONNECTIONS_ROUTES.read, { method: 'POST' })).status).toBe(403);

    await push({ mirror: mirror() });
    expect((await read()).mirror?.connectors[0].tools[0].policy).toBe('approve');

    // A tool running without asking: refused without the second click, and for a version he did not see
    const free = { kind: 'tool-policy', id: 'c1', tool: 'search', hash: HASH, policy: 'read' };
    expect((await change({ change: free })).status).toBe(403);
    expect((await change({ change: { ...free, hash: 'b'.repeat(64) }, confirmed: true })).status).toBe(400);
    expect((await change({ change: { ...free, tool: 'gone' }, confirmed: true })).status).toBe(404);
    expect((await change({ change: free, confirmed: true })).status).toBe(200);
    // Narrowing needs no second click
    expect((await change({ change: { kind: 'connector-enabled', id: 'c1', enabled: false } })).status).toBe(200);

    // Adding one: https only, and his second click
    const add = { kind: 'connector-add', name: 'Docs', url: 'http://docs.example.com/mcp', authKind: 'none' };
    expect((await change({ change: add, confirmed: true })).status).toBe(400);
    expect((await change({ change: { ...add, url: 'https://docs.example.com/mcp' } })).status).toBe(403);
    expect((await change({ change: { ...add, url: 'https://docs.example.com/mcp' }, confirmed: true })).status).toBe(
      200,
    );

    // A vault from this Mac's list only
    const chosen = { id: found.id, path: found.path, name: found.name };
    const other = { ...chosen, path: join(home.path, 'Elsewhere') };
    expect((await change({ change: { kind: 'obsidian', vault: other }, confirmed: true })).status).toBe(404);
    expect((await change({ change: { kind: 'obsidian', vault: chosen } })).status).toBe(403);
    expect((await change({ change: { kind: 'obsidian', vault: chosen }, confirmed: true })).status).toBe(200);

    // The extension takes them, then says which it made and which it could not
    const queued = await push({ mirror: null });
    expect(queued.changes.map(item => item.change.kind)).toEqual([
      'tool-policy',
      'connector-enabled',
      'connector-add',
      'obsidian',
    ]);
    const [first, ...rest] = queued.changes;
    await push({
      mirror: null,
      ack: rest.map(item => item.id),
      failed: [{ id: first.id, message: 'search changed: look again.' }],
    });
    const after = await read();
    expect(after.pending).toEqual([]);
    expect(after.failed.map(item => item.message)).toEqual(['search changed: look again.']);
    expect(JSON.stringify(after)).not.toContain('token');

    // Linking WhatsApp lets Ava write to him: his second click, also when a restart would link
    expect((await desktop(DESKTOP_CONNECTIONS_ROUTES.whatsapp, { action: 'link' })).status).toBe(403);
    expect((await desktop(DESKTOP_CONNECTIONS_ROUTES.whatsapp, { action: 'restart' })).status).toBe(403);

    // A change merged into one still waiting is judged as merged: an earlier widening needs the second click again
    expect((await change({ change: { kind: 'calendar', macEnabled: true }, confirmed: true })).status).toBe(200);
    expect((await change({ change: { kind: 'calendar', reminders: false } })).status).toBe(403);
    expect((await change({ change: { kind: 'calendar', reminders: false }, confirmed: true })).status).toBe(200);
    expect((await read()).pending.map(item => item.change)).toEqual([
      { kind: 'calendar', macEnabled: true, reminders: false },
    ]);
  });
});
