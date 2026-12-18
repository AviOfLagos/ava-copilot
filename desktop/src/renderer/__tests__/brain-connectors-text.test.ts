import { describe, expect, it } from 'vitest';
import type { BrainConnector } from '@protocol';
import {
  argsOf,
  asksWhy,
  brainConfirmWords,
  brainConnectorHint,
  callLine,
  canRunAlone,
  nextStep,
} from '../views/connections/brain-connectors-text';

// A made-up service: the repo is public
const connector = (over: Partial<BrainConnector> = {}): BrainConnector => ({
  id: 'c1',
  name: 'Notes',
  url: 'https://mcp.example.com/mcp',
  host: 'mcp.example.com',
  authKind: 'oauth',
  enabled: true,
  status: 'connected',
  lastError: null,
  secretSaved: true,
  tools: [
    {
      tool: 'search',
      title: null,
      description: 'Finds notes',
      hash: 'a'.repeat(64),
      state: 'ok',
      policy: 'read',
      readOnly: true,
      qualified: 'notes__search',
      destructive: false,
      why: [],
      confirm: false,
      schema: '',
    },
    {
      tool: 'create',
      title: null,
      description: 'Makes a note',
      hash: 'b'.repeat(64),
      state: 'new',
      policy: 'off',
      readOnly: false,
      qualified: 'notes__create',
      destructive: true,
      why: ['The service does not say it only reads.'],
      confirm: false,
      schema: '',
    },
  ],
  slug: 'notes',
  transport: 'http',
  command: null,
  headerName: null,
  calls: [],
  ...over,
});

describe('Connectors in Ava, in words', () => {
  it('says its state, where it is and how many tools he allowed', () => {
    expect(brainConnectorHint(connector())).toBe(
      'Connected · mcp.example.com · tools named notes__… · 2 tools, 1 allowed',
    );
    expect(brainConnectorHint(connector({ status: 'needs_auth', lastError: 'Sign in with the service.' }))).toBe(
      'Needs sign-in · mcp.example.com · tools named notes__… · Sign in with the service.',
    );
  });

  it('offers the one step that makes it work', () => {
    expect(nextStep(connector({ status: 'needs_auth' }))).toBe('sign-in');
    expect(nextStep(connector({ status: 'needs_auth', authKind: 'token' }))).toBe('token');
    expect(nextStep(connector({ status: 'needs_auth', authKind: 'header' }))).toBe('token');
    expect(nextStep(connector({ status: 'error' }))).toBe('reconnect');
    expect(nextStep(connector({ status: 'needs_auth', enabled: false }))).toBeNull();
    expect(nextStep(connector())).toBeNull();
  });

  it('asks for a second click only for more access', () => {
    const list = [connector()];
    expect(
      brainConfirmWords(list, { kind: 'add', name: 'Notes', url: 'https://x.example.com/mcp', authKind: 'none' }),
    ).toMatch(/Add Notes to Ava/);
    const tool = { kind: 'tool-policy', id: 'c1', tool: 'create', hash: 'b'.repeat(64) } as const;
    expect(brainConfirmWords(list, { ...tool, policy: 'approve' })).toMatch(/asks you before each use/);
    // search is already "Always allow": asking first is less
    expect(
      brainConfirmWords(list, {
        kind: 'tool-policy',
        id: 'c1',
        tool: 'search',
        hash: 'a'.repeat(64),
        policy: 'approve',
      }),
    ).toBeNull();
    expect(brainConfirmWords(list, { kind: 'enabled', id: 'c1', enabled: false })).toBeNull();
    expect(brainConfirmWords(list, { kind: 'sign-in', id: 'c1' })).toBeNull();
  });

  it('says why a tool always asks, and never offers to let it run alone', () => {
    const [search, create] = connector().tools;
    expect(asksWhy(search)).toBeNull();
    expect(canRunAlone(search)).toBe(true);
    expect(asksWhy(create)).toBe('Always asks first: The service does not say it only reads.');
    expect(canRunAlone(create)).toBe(false);
  });

  it('shows a call without its inputs or answer', () => {
    expect(callLine({ at: 0, tool: 'send_email', outcome: 'denied', ms: 40, error: 'You said no.' }, 5 * 60_000)).toBe(
      '5 min ago · send_email · You said no · 40 ms · You said no.',
    );
    expect(callLine({ at: 0, tool: 'list', outcome: 'ok', ms: 1500, error: null }, 0)).toBe(
      'just now · list · Done · 1.5 s',
    );
  });

  it('asks a second click to run a program, to point a connector elsewhere, and to stop always asking', () => {
    const list = [connector()];
    expect(
      brainConfirmWords(list, {
        kind: 'add',
        name: 'Files',
        authKind: 'none',
        transport: 'stdio',
        command: { command: 'npx', args: [] },
      }),
    ).toMatch(/Run npx on this Mac/);
    expect(brainConfirmWords(list, { kind: 'edit', id: 'c1', url: 'https://y.example.com/mcp' })).toMatch(/forgotten/);
    expect(brainConfirmWords(list, { kind: 'edit', id: 'c1', name: 'New name' })).toBeNull();
    expect(brainConfirmWords(list, { kind: 'tool-confirm', id: 'c1', tool: 'search', confirm: false })).toMatch(
      /Stop always asking/,
    );
    expect(brainConfirmWords(list, { kind: 'tool-confirm', id: 'c1', tool: 'search', confirm: true })).toBeNull();
  });

  it('reads arguments one per line', () => {
    expect(argsOf(' -y \n\n@scope/server\n/Users/me/notes ')).toEqual(['-y', '@scope/server', '/Users/me/notes']);
  });
});
