import { describe, expect, it } from 'vitest';
import type { BrainConnector } from '@protocol';
import { brainConfirmWords, brainConnectorHint, nextStep } from '../views/connections/brain-connectors-text';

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
    },
    {
      tool: 'create',
      title: null,
      description: 'Makes a note',
      hash: 'b'.repeat(64),
      state: 'new',
      policy: 'off',
      readOnly: false,
    },
  ],
  ...over,
});

describe('Connectors in Ava, in words', () => {
  it('says its state, where it is and how many tools he allowed', () => {
    expect(brainConnectorHint(connector())).toBe('Connected · mcp.example.com · 2 tools, 1 allowed');
    expect(brainConnectorHint(connector({ status: 'needs_auth', lastError: 'Sign in with the service.' }))).toBe(
      'Needs sign-in · mcp.example.com · Sign in with the service.',
    );
  });

  it('offers the one step that makes it work', () => {
    expect(nextStep(connector({ status: 'needs_auth' }))).toBe('sign-in');
    expect(nextStep(connector({ status: 'needs_auth', authKind: 'token' }))).toBe('token');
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
});
