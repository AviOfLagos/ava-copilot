import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '../../agent/types';

/**
 * The chat agent's WhatsApp actions against a scripted tab: reading back through a chat, and a reply that is checked
 * against the chat really open before anything is typed (30 Nov: a draft went to the wrong person).
 */
const tab = vi.hoisted(() => ({
  header: 'Test Person',
  state: 'chat_open' as string,
  typed: [] as string[],
  opened: { ok: true, reason: '', header: 'Test Person' },
  readBack: null as unknown,
  // What stands in the chat box, and what pressing Enter does to the page
  box: '',
  onEnter: 'sends' as 'sends' | 'stays' | 'reloads',
}));

vi.mock('../tab', () => ({
  findWhatsappTab: async () => ({ id: 7 }),
  probeTab: async () => ({ state: tab.state, header: tab.header, composerText: tab.box, outgoing: 0 }),
  runInTab: async (_id: number, func: { name: string }, arg: { text?: string }) => {
    if (func.name === 'openChatByName') return tab.opened;
    if (func.name === 'typeInComposer') {
      tab.typed.push(arg.text ?? '');
      tab.box = arg.text ?? '';
      return { ok: true, text: arg.text };
    }
    if (func.name === 'readChatBack') return tab.readBack;
    if (func.name === 'readOpenChat') return [{ from: 'them', text: 'hello' }];
    return null;
  },
}));
vi.mock('../selectors', () => ({ whatsappSelectors: async () => ({}) }));
vi.mock('@extension/storage', () => ({ threadStore: { get: async () => undefined } }));
vi.mock('../../people/sources', () => ({
  learnFromWhatsapp: async () => undefined,
  learnFromOwnWords: async () => undefined,
}));
const review = vi.hoisted(() => ({ calls: [] as unknown[], proceed: false, onClick: () => {} }));
vi.mock('../../gate/review', () => ({
  reviewAction: async (_c: unknown, _p: unknown, gated: unknown) => {
    review.calls.push(gated);
    if (review.proceed) {
      review.onClick();
      return { proceed: true, commit: null };
    }
    return { proceed: false, result: { error: 'The user has not confirmed yet.' } };
  },
  verifyCommit: async () => '',
}));
const twin = vi.hoisted(() => ({ sent: [] as string[][], offered: [] as string[][], order: [] as string[] }));
vi.mock('../../twin/whatsapp', () => ({
  twinStyleFor: async () => null,
  offerWhatsappDraft: async (chat: string, offered: string) => {
    // The lists of the test that made the call: an earlier test's draft may still be on its way
    const { offered: drafts, order } = twin;
    // Slower than the send, as a call to Ava Brain can be
    await new Promise(resolve => setTimeout(resolve, 5));
    drafts.push([chat, offered]);
    order.push('offered');
  },
  recordWhatsappSend: async (chat: string, offered: string) => {
    twin.sent.push([chat, offered]);
    twin.order.push('sent');
  },
}));
const registered = vi.hoisted(() => [] as { create: (context: AgentContext) => unknown }[]);
vi.mock('../../registry', () => ({ registerAgentAction: (action: never) => registered.push(action) }));

const { registerWhatsappActions, describeReadBack } = await import('../actions');
registerWhatsappActions();

type Callable = { call: (input: unknown) => Promise<{ error?: string | null; extractedContent?: string | null }> };
const context = {
  emitEvent: async () => undefined,
  markForm: () => undefined,
  browserContext: {
    switchTab: async () => ({
      sendKeys: async () => {
        if (tab.onEnter === 'sends') tab.box = '';
        if (tab.onEnter === 'reloads') {
          tab.state = 'loading';
          tab.header = '';
          tab.box = '';
        }
      },
    }),
  },
} as unknown as AgentContext;
const [, readChat, draftReply] = registered.map(action => action.create(context) as Callable);

beforeEach(() => {
  tab.header = 'Test Person';
  tab.state = 'chat_open';
  tab.typed = [];
  tab.opened = { ok: true, reason: '', header: 'Test Person' };
  tab.box = '';
  tab.onEnter = 'sends';
  review.calls = [];
  review.proceed = false;
  review.onClick = () => {};
  twin.sent = [];
  twin.offered = [];
  twin.order = [];
});

describe('reading back through a WhatsApp chat', () => {
  it('reads the open chat back to a day, with dates, when no name is given', async () => {
    tab.readBack = {
      messages: [
        { from: 'them', text: 'see you tomorrow', stamp: '18:00, 29/11/2026' },
        { from: 'me', text: 'ok', stamp: '18:05, 29/11/2026' },
      ],
      reachedStart: false,
      reachedSince: true,
      scrolls: 3,
    };
    const result = await readChat.call({ intent: '', since: '2026-11-29' });
    expect(result.error).toBeFalsy();
    expect(result.extractedContent).toContain('2 messages in "Test Person" from 2026-11-29 on');
    expect(result.extractedContent).toContain('[18:00, 29/11/2026] Test Person: see you tomorrow');
    expect(result.extractedContent).toContain('[18:05, 29/11/2026] Me: ok');
  });

  it('says when the chat does not reach back that far', () => {
    const text = describeReadBack(
      'Test Person',
      { messages: [], reachedStart: true, reachedSince: false, scrolls: 2 },
      '2026-01-01',
    );
    expect(text).toContain('does not reach back to 2026-01-01');
  });

  it('keeps the plain read of the last messages when neither count nor since is given', async () => {
    const result = await readChat.call({ intent: '', chat: 'Test Person' });
    expect(result.extractedContent).toContain('Last messages in "Test Person"');
  });

  it('fails plainly when no chat is open and none is named', async () => {
    tab.state = 'ready';
    tab.header = '';
    const result = await readChat.call({ intent: '' });
    expect(result.error).toContain('No chat is open');
  });
});

describe('a WhatsApp reply', () => {
  it('goes to the chat open now when no name is given', async () => {
    const result = await draftReply.call({ intent: '', message: 'on my way' });
    expect(tab.typed).toEqual(['on my way']);
    expect(JSON.stringify(review.calls[0])).toContain('Send on WhatsApp to \\"Test Person\\"');
    expect(result.error).toContain('not confirmed');
  });

  it('types nothing when the chat that opened is not the one named', async () => {
    tab.header = 'Someone Else';
    const result = await draftReply.call({ intent: '', chat: 'Test Person', message: 'on my way' });
    expect(tab.typed).toEqual([]);
    expect(result.error).toContain('nothing was typed or sent');
  });

  it('says plainly that a chat did not open', async () => {
    tab.opened = { ok: false, reason: 'not_opened', header: 'Someone Else' };
    const result = await draftReply.call({ intent: '', chat: 'Test Person', message: 'on my way' });
    expect(tab.typed).toEqual([]);
    expect(result.error).toContain('did not open');
  });
});

describe('what the twin is told about a WhatsApp reply', () => {
  const settled = () => new Promise(resolve => setTimeout(resolve, 20));

  it('is told a draft that went as typed, to the chat it went to', async () => {
    review.proceed = true;
    const result = await draftReply.call({ intent: '', message: 'on my way' });
    await settled();
    expect(result.extractedContent).toContain('Sent to Test Person');
    expect(twin.sent).toEqual([['Test Person', 'on my way']]);
    // The draft it kept first, then that it went: one draft, answered
    expect(twin.order).toEqual(['offered', 'sent']);
  });

  it('is told the draft is in the box, and no more, while it waits for the user', async () => {
    await draftReply.call({ intent: '', message: 'on my way' });
    await settled();
    expect(twin.offered).toEqual([['Test Person', 'on my way']]);
    expect(twin.sent).toEqual([]);
  });

  it('is told nothing when the words are still in the box after Enter', async () => {
    review.proceed = true;
    tab.onEnter = 'stays';
    await draftReply.call({ intent: '', message: 'on my way' });
    await settled();
    expect(twin.sent).toEqual([]);
  });

  it('is told nothing when the box cannot be read after Enter: a tab reloading is not a send', async () => {
    review.proceed = true;
    tab.onEnter = 'reloads';
    await draftReply.call({ intent: '', message: 'on my way' });
    await settled();
    expect(twin.sent).toEqual([]);
  });

  it('is told nothing when the box did not hold the draft as typed', async () => {
    review.proceed = true;
    review.onClick = () => {
      tab.box = 'on my way, 5 mins';
    };
    await draftReply.call({ intent: '', message: 'on my way' });
    await settled();
    expect(twin.sent).toEqual([]);
  });
});
