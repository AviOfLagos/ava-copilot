import { describe, expect, it } from 'vitest';
import { DESKTOP_CONNECTIONS_ROUTES, desktopConnectionsReplySchema } from '@protocol';
import type { ConnectionsMirror, DesktopConnectionsReply } from '@protocol';
import { isViewPath } from '../../main/brain';
import { listViews } from '../views/registry';
import '../views/register';
import {
  confirmWords,
  connectorHint,
  connectorUrlProblem,
  freshness,
  shortPath,
  STALE_MS,
  toolHint,
  uptime,
  waiting,
  whatsappLine,
} from '../views/connections/connections-text';

// Made-up connectors only: the repo is public
const HASH = 'a'.repeat(64);
const mirror: ConnectionsMirror = {
  connectors: [
    {
      id: 'c1',
      name: 'Notes server',
      host: 'mcp.example.com',
      kind: 'mcp_http',
      authKind: 'oauth',
      status: 'needs_auth',
      lastError: null,
      workspaces: 0,
      tools: [
        {
          tool: 'search',
          title: null,
          description: 'Finds notes',
          hash: HASH,
          state: 'ok',
          policy: 'approve',
          readOnly: true,
        },
      ],
    },
  ],
  calendar: { macEnabled: false, macCalendarIds: null, icsSet: false, reminders: true, remindMinutes: 5 },
  obsidian: { vaultId: null, name: null, readNotes: true, lastSyncAt: null, lastError: null },
  updatedAt: 1,
};
const reply = (changes: Partial<DesktopConnectionsReply> = {}): DesktopConnectionsReply =>
  desktopConnectionsReplySchema.parse({
    ok: true,
    mirror,
    receivedAt: 1000,
    pending: [],
    failed: [],
    brain: { version: '1.0.0', startedAt: 0 },
    vaults: { vaults: [], chosen: null },
    calendar: { access: 'granted', calendars: [], message: null },
    whatsapp: {
      state: 'linked',
      qr: null,
      number: '15550100',
      ownerNumber: null,
      message: null,
      queued: 0,
      sentLastHour: 0,
      sendLimitPerHour: 30,
    },
    ...changes,
  });

describe('Connections view', () => {
  it('is registered, after Models, and its routes go through the view door', () => {
    const ids = listViews().map(view => view.id);
    expect(ids).toContain('connections');
    expect(ids.indexOf('connections')).toBe(ids.indexOf('models') + 1);
    for (const path of Object.values(DESKTOP_CONNECTIONS_ROUTES)) expect(isViewPath(path)).toBe(true);
  });

  it('asks for a second click only for a change that gives Ava more access', () => {
    const tool = { kind: 'tool-policy', id: 'c1', tool: 'search', hash: HASH } as const;
    expect(confirmWords(mirror, { ...tool, policy: 'read' })).toMatch(/without asking/);
    expect(confirmWords(mirror, { ...tool, policy: 'off' })).toBeNull();
    expect(confirmWords(mirror, { kind: 'connector-enabled', id: 'c1', enabled: false })).toBeNull();
    expect(
      confirmWords(mirror, { kind: 'connector-add', name: 'Docs', url: 'https://d.example.com', authKind: 'none' }),
    ).toMatch(/Add Docs/);
    expect(confirmWords(mirror, { kind: 'obsidian', vault: { id: 'v', path: '/v', name: 'Vault' } })).toMatch(/Vault/);
    expect(confirmWords(mirror, { kind: 'calendar', reminders: false })).toBeNull();
  });

  it('says things in the extension’s words', () => {
    expect(connectorHint(mirror.connectors[0])).toBe(
      'Needs sign-in · mcp.example.com · 1 tools · in no workspace yet: choose them in the browser · sign in from the browser’s Connectors',
    );
    expect(toolHint(mirror.connectors[0].tools[0])).toBe('Finds notes · Its server says it only reads');
    expect(connectorUrlProblem('http://d.example.com')).toMatch(/https/);
    expect(connectorUrlProblem('http://localhost:3000/mcp')).toBeNull();
    expect(whatsappLine(reply().whatsapp)).toBe('Linked · +15550100');
    expect(uptime(0, 3 * 3600_000)).toBe('up 3 h');
    expect(shortPath('/Users/someone/Notes/Vault')).toBe('~/Notes/Vault');
    expect(shortPath(`/private/tmp/${'x'.repeat(60)}/vaults/Reading`)).toBe('…/vaults/Reading');
  });

  it('says how current the browser’s picture is, and what waits for it', () => {
    expect(freshness(reply(), 1000)).toBeNull();
    expect(freshness(reply(), 1000 + STALE_MS)).toMatch(/3 minutes ago/);
    expect(freshness(reply({ receivedAt: null }), 0)).toMatch(/not sent/);
    const pending = reply({
      pending: [{ id: 'q', at: 1, change: { kind: 'connector-enabled', id: 'c1', enabled: false } }],
    });
    expect(waiting(pending, change => 'id' in change && change.id === 'c1')).toBe(true);
    expect(waiting(reply(), () => true)).toBe(false);
  });
});
