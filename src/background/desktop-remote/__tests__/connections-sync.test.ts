import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_SETTINGS, DEFAULT_OBSIDIAN_SYNC, DEFAULT_OBSIDIAN_VAULT } from '@extension/storage';
import type { ConnectorRecord, ToolFingerprint } from '@extension/storage';
import { connectionsMirrorSchema } from '@src/shared/lib/protocol/companion';
import type {
  ConnectionsChange,
  ConnectionsMirror,
  ConnectionsPushReply,
  ConnectionsPushRequest,
} from '@src/shared/lib/protocol/companion';
import {
  buildConnectionsMirror,
  CONNECTIONS_RESEND_MS,
  ConnectionsSync,
  DEFAULT_CONNECTIONS_SYNC_STATE,
} from '../connections-sync';
import type { ConnectionsSyncState } from '../connections-sync';

// Made-up connectors and addresses only: the repo is public
const connector = (changes: Partial<ConnectorRecord> = {}): ConnectorRecord => ({
  id: 'c1',
  name: 'Notes server',
  kind: 'mcp_http',
  url: 'https://mcp.example.com/mcp?key=never-sent',
  authKind: 'oauth',
  secretRef: 'connector:c1',
  workspaceIds: ['w1'],
  status: 'connected',
  toolPolicy: { search: 'read' },
  lastError: null,
  createdAt: 1,
  updatedAt: 1,
  ...changes,
});
const print = (tool: string, changes: Partial<ToolFingerprint> = {}): ToolFingerprint => ({
  id: `c1:${tool}`,
  connectorId: 'c1',
  tool,
  hash: 'a'.repeat(64),
  approved: true,
  seenAt: 1,
  description: `Does ${tool}`,
  ...changes,
});

describe('buildConnectionsMirror', () => {
  it('pictures connectors, tools as they may run now, and choices, with no token or secret address', () => {
    const mirror = buildConnectionsMirror({
      connectors: [connector()],
      fingerprints: [
        print('search', { annotations: { readOnlyHint: true } }),
        print('write', { approved: false, everApproved: true }),
        print('fresh', { approved: false }),
      ],
      calendar: { ...DEFAULT_CALENDAR_SETTINGS, icsUrl: 'https://calendar.example.com/private-secret/basic.ics' },
      obsidian: { ...DEFAULT_OBSIDIAN_VAULT, source: 'brain', vaultId: 'v1', name: 'Test Vault', path: '/x' },
      obsidianSync: { ...DEFAULT_OBSIDIAN_SYNC, lastSyncAt: 5 },
      now: 9,
    });
    expect(() => connectionsMirrorSchema.parse(mirror)).not.toThrow();
    const text = JSON.stringify(mirror);
    expect(text).not.toContain('never-sent');
    expect(text).not.toContain('private-secret');
    expect(mirror.connectors[0].host).toBe('mcp.example.com');
    expect(mirror.connectors[0].tools.map(tool => [tool.tool, tool.state, tool.policy, tool.readOnly])).toEqual([
      ['fresh', 'new', 'off', false],
      ['search', 'ok', 'read', true],
      ['write', 'changed', 'off', false],
    ]);
    expect(mirror.calendar.icsSet).toBe(true);
    expect(mirror.obsidian).toMatchObject({ vaultId: 'v1', name: 'Test Vault', lastSyncAt: 5 });
    // A connector that is off runs nothing
    const off = buildConnectionsMirror({
      connectors: [connector({ status: 'disabled' })],
      fingerprints: [print('search')],
      calendar: DEFAULT_CALENDAR_SETTINGS,
      obsidian: DEFAULT_OBSIDIAN_VAULT,
      obsidianSync: DEFAULT_OBSIDIAN_SYNC,
      now: 9,
    });
    expect(off.connectors[0].tools[0].policy).toBe('off');
    expect(off.obsidian.vaultId).toBeNull();
  });
});

function harness(apply: (change: ConnectionsChange) => Promise<void> = async () => undefined) {
  let state: ConnectionsSyncState = { ...DEFAULT_CONNECTIONS_SYNC_STATE };
  let now = 1000;
  const sent: ConnectionsPushRequest[] = [];
  let reply: ConnectionsPushReply = { ok: true, changes: [] };
  const applied = vi.fn(apply);
  const sync = new ConnectionsSync({
    read: async () => ({ updatedAt: now }) as unknown as ConnectionsMirror,
    push: async request => {
      sent.push(request);
      return reply;
    },
    apply: applied,
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    now: () => now,
  });
  return {
    sync,
    sent,
    applied,
    state: () => state,
    setReply: (next: ConnectionsPushReply) => (reply = next),
    later: (ms: number) => (now += ms),
  };
}

describe('ConnectionsSync', () => {
  it('sends the picture when it changed or a minute passed', async () => {
    const test = harness();
    await test.sync.tick();
    await test.sync.tick();
    expect(test.sent.map(request => request.mirror !== null)).toEqual([true, false]);
    test.later(CONNECTIONS_RESEND_MS);
    await test.sync.tick();
    expect(test.sent[2].mirror).not.toBeNull();
  });

  it('never runs two ticks at once, so a slow change is not made twice', async () => {
    let release = () => {};
    const test = harness(() => new Promise<void>(done => (release = done)));
    test.setReply({ ok: true, changes: [{ id: 'a', at: 1, change: { kind: 'connector-remove', id: 'c1' } }] });
    const first = test.sync.tick();
    await new Promise(done => setTimeout(done, 0));
    await test.sync.tick();
    release();
    await first;
    expect(test.applied).toHaveBeenCalledTimes(1);
    expect(test.state().ack).toEqual(['a']);
  });

  it('makes his changes, and tells Ava Brain which it made and which it could not, with why', async () => {
    const test = harness(async change => {
      if (change.kind === 'tool-policy') throw new Error('search changed while you were looking at it.');
    });
    test.setReply({
      ok: true,
      changes: [
        { id: 'a', at: 1, change: { kind: 'connector-enabled', id: 'c1', enabled: false } },
        {
          id: 'b',
          at: 2,
          change: { kind: 'tool-policy', id: 'c1', tool: 'search', hash: 'a'.repeat(64), policy: 'read' },
        },
      ],
    });
    await test.sync.tick();
    expect(test.applied).toHaveBeenCalledTimes(2);
    expect(test.state()).toMatchObject({
      ack: ['a'],
      failed: [{ id: 'b', message: 'search changed while you were looking at it.' }],
    });
    test.setReply({ ok: true, changes: [] });
    await test.sync.tick();
    expect(test.sent[1]).toMatchObject({
      ack: ['a'],
      failed: [{ id: 'b', message: 'search changed while you were looking at it.' }],
    });
    expect(test.state()).toMatchObject({ ack: [], failed: [] });
  });
});
