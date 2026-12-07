import { tool } from 'ai';
import type { ToolSet } from 'ai';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Approvals } from '../assistant/approvals';
import { AvaStore } from '../assistant/store';
import { ChatsStore } from '../chats/store';
import { stepsOf, toolEnded, toolStarted } from '../chats/live';
import type { LiveTurn } from '../chats/live';
import { gateTools } from '../permissions/gate';
import { PermissionsStore } from '../permissions/store';

const CHAT = 'dc_autochat0001';

function setup(opts: { auto: boolean; unattended?: boolean }) {
  const store = new AvaStore(':memory:');
  const permissions = new PermissionsStore(store.database, () => 1000);
  const approvals = new Approvals({ tell: async () => undefined });
  const ran: string[] = [];
  const make = (name: string) =>
    tool({
      description: name,
      inputSchema: z.object({ note: z.string().optional(), text: z.string().optional() }),
      execute: async () => {
        ran.push(name);
        return name === 'send_whatsapp' ? { sent: true } : { ok: true };
      },
    });
  const tools: ToolSet = { remember: make('remember'), send_whatsapp: make('send_whatsapp') };
  const turn = {
    conversation: CHAT,
    signal: new AbortController().signal,
    deadline: Date.now() + 5 * 60_000,
    auto: opts.auto,
    autoApproved: new Set<string>(),
  };
  const gated = gateTools(tools, { permissions, approvals, turn, unattended: opts.unattended });
  const run = (name: string, id: string, input: unknown = {}) =>
    gated[name].execute!(input as never, { toolCallId: id, messages: [] } as never) as Promise<Record<string, unknown>>;
  return { permissions, approvals, ran, run, turn, store };
}

describe('Auto mode in the window (#211)', () => {
  it('lets a step he set to ask go ahead, logs it and marks the call', async () => {
    const { permissions, approvals, ran, run, turn } = setup({ auto: true });
    permissions.setPolicy('remember', 'ask');
    expect((await run('remember', 'call-1', { note: 'likes tea' })).ok).toBe(true);
    expect(approvals.pending(CHAT)).toEqual([]);
    expect(ran).toEqual(['remember']);
    expect(turn.autoApproved.has('call-1')).toBe(true);
    expect(permissions.recent()[0].outcome).toBe('auto-approved');
  });

  it('never marks a WhatsApp send: it asks in its own code, Auto or not', async () => {
    const { run, turn } = setup({ auto: true });
    await run('send_whatsapp', 'call-2', { text: 'hi' });
    expect(turn.autoApproved.size).toBe(0);
  });

  it('keeps the ask for handing work to the browser or a service', async () => {
    const store = new AvaStore(':memory:');
    const permissions = new PermissionsStore(store.database, () => 1000);
    const approvals = new Approvals({ tell: async () => undefined });
    permissions.setPolicy('use_browser', 'ask');
    const turn = {
      conversation: CHAT,
      signal: new AbortController().signal,
      deadline: Date.now() + 5 * 60_000,
      auto: true,
      autoApproved: new Set<string>(),
    };
    const tools: ToolSet = {
      use_browser: tool({ description: 'b', inputSchema: z.object({}), execute: async () => ({ ok: true }) }),
    };
    const gated = gateTools(tools, { permissions, approvals, turn });
    const asked = gated.use_browser.execute!({} as never, { toolCallId: 'b1', messages: [] } as never) as Promise<
      Record<string, unknown>
    >;
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(approvals.pending(CHAT)).toHaveLength(1);
    approvals.decide(CHAT, approvals.pending(CHAT)[0].code, 'deny');
    expect((await asked).ok).toBe(false);
    expect(turn.autoApproved.size).toBe(0);
  });

  it('still asks in a turn that read outside content', async () => {
    const { permissions, approvals, run, turn } = setup({ auto: true });
    (turn as { tainted?: boolean }).tainted = true;
    permissions.setPolicy('remember', 'ask');
    const asked = run('remember', 'call-5', { note: 'x' });
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(approvals.pending(CHAT)).toHaveLength(1);
    approvals.decide(CHAT, approvals.pending(CHAT)[0].code, 'deny');
    expect((await asked).ok).toBe(false);
    expect(turn.autoApproved.size).toBe(0);
  });

  it('asks as before when Auto is off, or in a run nobody watches', async () => {
    const off = setup({ auto: false });
    off.permissions.setPolicy('remember', 'ask');
    const asked = off.run('remember', 'call-3', { note: 'x' });
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(off.approvals.pending(CHAT)).toHaveLength(1);
    off.approvals.decide(CHAT, off.approvals.pending(CHAT)[0].code, 'deny');
    expect((await asked).ok).toBe(false);
    const agent = setup({ auto: true, unattended: true });
    agent.permissions.setPolicy('remember', 'ask');
    expect((await agent.run('remember', 'call-4', { note: 'x' })).ok).toBe(false);
    expect(agent.turn.autoApproved.size).toBe(0);
  });

  it('keeps the switch per chat; a new chat starts off', () => {
    const store = new AvaStore(':memory:');
    const chats = new ChatsStore(store.database);
    expect(chats.auto(CHAT)).toBe(false);
    chats.setAuto(CHAT, true);
    expect(chats.auto(CHAT)).toBe(true);
    expect(chats.auto('dc_otherchat0001')).toBe(false);
    chats.setAuto(CHAT, false);
    expect(chats.auto(CHAT)).toBe(false);
  });

  it('marks the step in the chat', () => {
    const live: LiveTurn = { version: 0, startedAt: 0, phase: 'thinking', parts: [] };
    toolStarted(live, 'a', 'remember', {});
    toolStarted(live, 'b', 'recall', {});
    toolEnded(live, 'a', true, { ok: true }, true);
    toolEnded(live, 'b', true, { ok: true });
    expect(stepsOf(live).map(step => step.auto)).toEqual([true, undefined]);
  });

  it('never skips a connected service’s own ask', () => {
    const tools = readFileSync(join(__dirname, '..', 'assistant', 'tools.ts'), 'utf8');
    const connector = tools.slice(tools.indexOf('export function connectorToolFor'));
    expect(connector).not.toMatch(/turn\.auto/);
    expect(connector).toContain("if (item.policy === 'approve') {");
  });

  it('is written only by his click in the window', () => {
    const src = join(__dirname, '..');
    const writers = ['chats/routes.ts', 'chats/store.ts'];
    for (const file of writers) expect(readFileSync(join(src, file), 'utf8')).toContain('setAuto');
    // Not a tool, not the loop, not the WhatsApp path
    for (const file of ['assistant/tools.ts', 'assistant/loop.ts', 'whatsapp/index.ts']) {
      let text = '';
      try {
        text = readFileSync(join(src, file), 'utf8');
      } catch {
        continue;
      }
      expect(text, file).not.toContain('setAuto');
    }
  });
});
