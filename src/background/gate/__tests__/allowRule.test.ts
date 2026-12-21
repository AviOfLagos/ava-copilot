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

const { permissionRulesStore, threadStore, gateLogStore, countReasons } = await import('@extension/storage');
const { askOrAllowed } = await import('../allowRule');
const { ConfirmGate } = await import('../confirmGate');
const { ExecutionState } = await import('../../agent/event/types');
import type { ConfirmRequest, RuleCandidate } from '@extension/storage';
import type { AgentContext } from '../../agent/types';

/** One card with a rule behind it, for a place with no page to read a scope from (speaking in a call). */

const speak: RuleCandidate = { kind: 'send', scope: 'meet:speak/abc-defg-hij', label: 'Speak in Google Meet calls' };

function request(): ConfirmRequest {
  return {
    id: crypto.randomUUID(),
    taskId: 't1',
    mode: 'commit',
    kind: 'send',
    intent: 'Say it',
    target: 'Ava',
    pageTitle: 'Standup',
    pageUrl: 'https://meet.google.com/abc-defg-hij',
    fields: [{ label: 'Words', value: 'Hello' }],
    context: '',
  };
}

/** A task whose user answers every card: Allow once, or Allow every time. */
function user(answer: 'approve' | 'decline', always: boolean, taskId = 't1') {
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
      setTimeout(() => confirmGate.answer(card.id, answer === 'approve', undefined, always));
    },
  } as unknown as AgentContext;
  return { context, cards };
}

beforeEach(async () => {
  // The user's own chat at the computer: the one a saved rule may answer for
  await threadStore.remove('t1').catch(() => undefined);
  await threadStore.create({ id: 't1', origin: 'user' });
  for (const rule of await permissionRulesStore.list()) await permissionRulesStore.remove(rule.id);
});

describe('askOrAllowed', () => {
  it('offers Allow every time, saves the rule on it, and skips the card afterwards', async () => {
    const first = user('approve', true);
    expect(await askOrAllowed(first.context, request(), speak)).toBe('approved');
    expect(first.cards[0]!.always).toMatchObject({ kind: 'send', scope: 'meet:speak/abc-defg-hij' });
    expect(await permissionRulesStore.list()).toHaveLength(1);

    const later = user('decline', false);
    expect(await askOrAllowed(later.context, request(), speak)).toBe('approved');
    expect(later.cards).toHaveLength(0);
    expect((await permissionRulesStore.list())[0]!.uses).toBe(1);
  });

  it('never answers for, or offers a rule to, a run that read outside content', async () => {
    await permissionRulesStore.allow(speak);
    for (const fields of [
      { origin: 'agent' as const, tainted: true },
      { origin: 'agent' as const },
      { tainted: true },
    ]) {
      const thread = await threadStore.create(fields);
      const asked = user('approve', true, thread.id);
      expect(await askOrAllowed(asked.context, request(), speak)).toBe('approved');
      expect(asked.cards).toHaveLength(1);
      expect(asked.cards[0]!.always).toBeUndefined();
    }
    // The saved rule was not used, and nothing new was saved
    expect(await permissionRulesStore.list()).toHaveLength(1);
    expect((await permissionRulesStore.list())[0]!.uses).toBe(0);
  });

  it('still answers from a rule for a clean agent run', async () => {
    await permissionRulesStore.allow(speak);
    const thread = await threadStore.create({ origin: 'agent', tainted: false });
    const later = user('decline', false, thread.id);
    expect(await askOrAllowed(later.context, request(), speak)).toBe('approved');
    expect(later.cards).toHaveLength(0);
  });

  it('Allow once and a refusal save nothing', async () => {
    expect(await askOrAllowed(user('approve', false).context, request(), speak)).toBe('approved');
    expect(await askOrAllowed(user('decline', true).context, request(), speak)).toBe('declined');
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });

  it('still asks for a repeat, rule or not, and offers no rule on it', async () => {
    await permissionRulesStore.allow(speak);
    const asked = user('approve', true);
    const repeat = { status: 'started' as const, at: 1, label: 'say words' };
    expect(await askOrAllowed(asked.context, { ...request(), repeat }, speak)).toBe('approved');
    expect(asked.cards).toHaveLength(1);
    expect(asked.cards[0]!.always).toBeUndefined();
  });

  it('speaks by a rule only in the meeting it was made for (#462)', async () => {
    await permissionRulesStore.allow(speak);
    const other = user('approve', false);
    const otherCall: RuleCandidate = { ...speak, scope: 'meet:speak/xyz-abcd-efg' };
    expect(await askOrAllowed(other.context, request(), otherCall)).toBe('approved');
    expect(other.cards).toHaveLength(1);
    // Every call, or a call whose code could not be read, is never a rule
    for (const scope of ['meet:speak', '']) {
      const asked = user('approve', true);
      expect(await askOrAllowed(asked.context, request(), { ...speak, scope })).toBe('approved');
      expect(asked.cards[0]!.always).toBeUndefined();
    }
    expect(await permissionRulesStore.list()).toHaveLength(1);
  });

  it('offers no rule in a chat started from WhatsApp or by voice', async () => {
    for (const origin of ['whatsapp', 'voice'] as const) {
      const thread = await threadStore.create({ origin, tainted: false });
      const asked = user('approve', true, thread.id);
      expect(await askOrAllowed(asked.context, request(), speak)).toBe('approved');
      expect(asked.cards[0]!.always).toBeUndefined();
    }
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });

  it('never offers a rule for money, deleting or access', async () => {
    for (const kind of ['purchase', 'delete', 'permission'] as const) {
      const asked = user('approve', true);
      const candidate: RuleCandidate = { kind, scope: 'meet:speak/abc-defg-hij', label: kind };
      expect(await askOrAllowed(asked.context, { ...request(), kind }, candidate)).toBe('approved');
      expect(asked.cards[0]!.always).toBeUndefined();
    }
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });
});

describe('gate decision log (#363)', () => {
  const settled = () => gateLogStore.record({ ruleId: null, kind: 'x', outcome: 'declined', reason: 'no rule' });

  beforeEach(async () => {
    await gateLogStore.clear();
  });

  it('logs the rule that answered, with no content', async () => {
    const rule = (await permissionRulesStore.allow(speak))!;
    await askOrAllowed(user('decline', false).context, request(), speak);
    await settled();
    const [first] = await gateLogStore.list();
    expect(first).toMatchObject({ ruleId: rule.id, kind: 'send', outcome: 'answered', reason: 'rule' });
    expect(JSON.stringify(await gateLogStore.list())).not.toMatch(/Hello|meet\.google|abc-defg/);
  });

  it('logs why a rule did not answer: nothing saved, a repeat, outside content, an unreadable chat', async () => {
    await askOrAllowed(user('approve', false).context, request(), speak);
    await permissionRulesStore.allow(speak);
    const repeat = { status: 'started' as const, at: 1, label: 'say words' };
    await askOrAllowed(user('approve', false).context, { ...request(), repeat }, speak);
    const dirty = await threadStore.create({ origin: 'agent', tainted: true });
    await askOrAllowed(user('approve', false, dirty.id).context, request(), speak);
    await askOrAllowed(user('approve', false, 'no-such-chat').context, request(), speak);
    await settled();
    const reasons = (await gateLogStore.list()).map(entry => entry.reason);
    expect(reasons.slice(0, 4)).toEqual(['no rule', 'repeat', 'tainted', 'unknown taint']);
    expect((await gateLogStore.list()).slice(0, 4).every(entry => entry.outcome === 'declined')).toBe(true);
  });

  it('logs a kind that never gets a rule', async () => {
    await askOrAllowed(user('approve', false).context, request(), { ...speak, scope: 'meet:speak' });
    await settled();
    expect((await gateLogStore.list())[0]!.reason).toBe('never-rule kind');
  });

  it('keeps the newest 300 and counts by reason', async () => {
    for (let i = 0; i < 305; i++) {
      await gateLogStore.record({
        ruleId: null,
        kind: 'send',
        outcome: 'declined',
        reason: i % 2 ? 'repeat' : 'tainted',
      });
    }
    const entries = await gateLogStore.list();
    expect(entries).toHaveLength(300);
    expect(countReasons(entries)).toEqual([
      { reason: 'repeat', count: 150 },
      { reason: 'tainted', count: 150 },
    ]);
  });
});
