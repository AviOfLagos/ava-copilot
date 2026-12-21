import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const { permissionRulesStore, threadStore, toolScope, gateLogStore } = await import('@extension/storage');
const { reviewToolCall } = await import('../gate');
const { ConfirmGate } = await import('../../gate/confirmGate');
const { ExecutionState } = await import('../../agent/event/types');
import type { ConfirmRequest } from '@extension/storage';
import type { AgentContext } from '../../agent/types';

/** A saved "Allow every time" for one connector tool never answers for a run that read content from outside. */

const review = {
  connector: { id: 'c1', name: 'Mail', url: 'https://mcp.example/mcp' },
  tool: { tool: 'update_record', title: 'Update a record', annotations: null, hash: 'h1' },
  args: { id: 'r1', status: 'done' },
  intent: 'Mark it done',
};

function user(taskId: string, always: boolean) {
  const confirmGate = new ConfirmGate();
  const cards: ConfirmRequest[] = [];
  const context = {
    taskId,
    confirmGate,
    controller: new AbortController(),
    emitEvent: async (_actor: unknown, state: string, details: string) => {
      if (state !== ExecutionState.ACT_CONFIRM) return;
      const card = JSON.parse(details) as ConfirmRequest;
      cards.push(card);
      setTimeout(() => confirmGate.answer(card.id, true, undefined, always));
    },
  } as unknown as AgentContext;
  return { context, cards };
}

beforeEach(async () => {
  for (const rule of await permissionRulesStore.list()) await permissionRulesStore.remove(rule.id);
  await permissionRulesStore.allow({
    kind: 'tool',
    scope: toolScope('c1', 'update_record', 'h1'),
    label: 'Run Mail › Update a record',
  });
});

describe('a connector tool call and a saved rule', () => {
  it('is approved without a card on a clean chat', async () => {
    const thread = await threadStore.create({ origin: 'user' });
    const run = user(thread.id, false);
    expect(await reviewToolCall(run.context, review)).toBe('approved');
    expect(run.cards).toHaveLength(0);
    expect((await permissionRulesStore.list())[0]!.uses).toBe(1);
  });

  it('shows the card, offers no rule and saves none on a tainted run', async () => {
    for (const fields of [
      { origin: 'agent' as const, tainted: true },
      { origin: 'agent' as const },
      { tainted: true },
    ]) {
      const thread = await threadStore.create(fields);
      const run = user(thread.id, true);
      expect(await reviewToolCall(run.context, review)).toBe('approved');
      expect(run.cards).toHaveLength(1);
      expect(run.cards[0]!.always).toBeUndefined();
    }
    expect(await permissionRulesStore.list()).toHaveLength(1);
    expect((await permissionRulesStore.list())[0]!.uses).toBe(0);
  });

  it('never keeps or uses a rule for a tool that sends: it names no recipient (#462)', async () => {
    const send = { ...review, tool: { ...review.tool, tool: 'send_message', title: 'Send a message' } };
    await permissionRulesStore.allow({ kind: 'tool', scope: toolScope('c1', 'send_message', 'h1'), label: 'x' });
    const thread = await threadStore.create({ origin: 'user' });
    const run = user(thread.id, true);
    expect(await reviewToolCall(run.context, send)).toBe('approved');
    expect(run.cards).toHaveLength(1);
    expect(run.cards[0]!.always).toBeUndefined();
  });

  it('offers no rule in a chat started from WhatsApp or by voice', async () => {
    for (const origin of ['whatsapp', 'voice'] as const) {
      const thread = await threadStore.create({ origin, tainted: false });
      const run = user(thread.id, true);
      await permissionRulesStore.clear();
      expect(await reviewToolCall(run.context, review)).toBe('approved');
      expect(run.cards[0]!.always).toBeUndefined();
    }
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });

  it('shows the card when the chat cannot be read', async () => {
    const run = user('no-such-chat', false);
    expect(await reviewToolCall(run.context, review)).toBe('approved');
    expect(run.cards).toHaveLength(1);
    expect(run.cards[0]!.always).toBeUndefined();
  });
});

describe('the decision log for a connector tool (#363)', () => {
  const last = async () => {
    await gateLogStore.record({ ruleId: null, kind: 'x', outcome: 'declined', reason: 'no rule' });
    const all = await gateLogStore.list();
    return all[all.length - 2]!;
  };

  it('says "fingerprint changed" when the tool is not the one that was allowed', async () => {
    const thread = await threadStore.create({ origin: 'user' });
    const changed = { ...review, tool: { ...review.tool, hash: 'h2' } };
    await reviewToolCall(user(thread.id, false).context, changed);
    expect(await last()).toMatchObject({
      kind: 'tool',
      outcome: 'declined',
      reason: 'fingerprint changed',
      ruleId: null,
    });
  });

  it('says which rule answered, and keeps the arguments out', async () => {
    const thread = await threadStore.create({ origin: 'user' });
    await reviewToolCall(user(thread.id, false).context, review);
    const entry = await last();
    expect(entry).toMatchObject({ outcome: 'answered', reason: 'rule' });
    expect(entry.ruleId).toBe((await permissionRulesStore.list())[0]!.id);
    expect(JSON.stringify(entry)).not.toMatch(/r1|done|Mail/);
  });
});
