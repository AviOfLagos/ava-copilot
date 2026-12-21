import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

const local: Record<string, unknown> = {};
vi.hoisted(() => {
  vi.stubGlobal('chrome', {
    i18n: { getMessage: (key: string) => key },
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in store()).map(k => [k, store()[k]])),
        set: async (items: Record<string, unknown>) => void Object.assign(store(), items),
        onChanged: { addListener: () => undefined },
      },
    },
  });
});
function store() {
  return local;
}

const { emptyProductProfile, productStore, teamStore } = await import('@extension/storage');
const { agentMailCheck } = await import('../mail');

// Made-up product and people only: the repo is public
const viaApp = { name: 'NexMail', url: null, kind: 'companion' } as const;
const direct = { name: 'NexMail', url: 'https://mail.example.com/mcp', kind: 'mcp_http' } as const;
const scope = { workspaceId: 'acme', agentId: 'growth_marketing' };

describe('An agent’s email from the browser (#79)', () => {
  it('names the agent and its product’s sender, and fills the sender in so the card shows it', async () => {
    await productStore.save({
      ...emptyProductProfile({ id: 'acme', name: 'Acme' }),
      email: { from: 'hello@acme.example', replyTo: 'hello@acme.example', via: 'nexmail' },
    });
    const args: Record<string, unknown> = { to: ['ada@example.com'] };
    expect(await agentMailCheck(viaApp, 'send_email', args, scope)).toEqual({
      caller: { agent: 'growth_marketing', sender: 'hello@acme.example' },
    });
    expect(args.from).toBe('hello@acme.example');
  });

  it('leaves the user’s own chats alone', async () => {
    const args = { to: ['someone@gmail.com'] };
    expect(await agentMailCheck(direct, 'send_email', args, { workspaceId: 'acme', agentId: null })).toEqual({});
  });

  it('refuses an address on the do-not-write list before anything leaves', async () => {
    await teamStore.suppress('stop@example.com', 'unsubscribed', Date.now());
    const result = await agentMailCheck(viaApp, 'send_email', { to: ['Stop+x@Example.com'] }, scope);
    expect(result).toEqual({
      refused: expect.stringMatching(/stop@example.com asked not to be written to \(unsubscribed\)/),
    });
  });

  it('refuses an agent’s send through a NexMail added here directly, which would pass no limits', async () => {
    const result = await agentMailCheck(direct, 'send_email', { to: ['ada@example.com'] }, scope);
    expect(result).toEqual({ refused: expect.stringMatching(/through NexMail in the Ava app/) });
    // Reading is fine
    expect(await agentMailCheck(direct, 'list_conversations', {}, scope)).toHaveProperty('caller');
  });
});
