import { describe, expect, it } from 'vitest';
import { Approvals, APPROVAL_MS } from '../assistant/approvals';
import { AvaStore } from '../assistant/store';
import { interactionsRoutes } from '../interactions/routes';
import { askRecorder, InteractionsStore, SHOWN_MS } from '../interactions/store';

const CHAT = 'dc_abcdefgh12';
const OTHER = 'dc_zzzzzzzz99';

/** Approvals wired to a kept record, as app.ts does, with a clock and codes the test sets. */
function setup() {
  let now = 1_000_000;
  const codes = ['1111', '2222', '3333', '4444'];
  const ids = ['int_aaaaaaaa01', 'int_aaaaaaaa02', 'int_aaaaaaaa03', 'int_aaaaaaaa04'];
  const store = new AvaStore(':memory:');
  const interactions = new InteractionsStore(store.database, () => now);
  const told: string[] = [];
  const approvals = new Approvals({
    tell: async (_conversation, text) => void told.push(text),
    now: () => now,
    code: () => codes.shift()!,
    id: () => ids.shift()!,
    record: askRecorder(interactions),
  });
  const ask = (conversation = CHAT, always = false, signal = new AbortController().signal) =>
    approvals.ask(
      conversation,
      'Keep a note, with:\n{"note":"likes tea"}',
      signal,
      Infinity,
      always ? { always: () => undefined } : {},
    );
  return { approvals, interactions, store, told, ask, advance: (ms: number) => void (now += ms), time: () => now };
}

describe('Requests that wait for his click, kept (docs/agent-ui/spec.md §3.1)', () => {
  it('keeps an ask as an open record with what Ava would do, and the code only while it is open', async () => {
    const { interactions, ask, approvals } = setup();
    const answer = ask(CHAT, true);
    const [open] = interactions.forChat(CHAT);
    expect(open).toMatchObject({
      id: 'int_aaaaaaaa01',
      kind: 'approval',
      origin: { kind: 'chat' },
      status: 'open',
      approval: { action: 'Keep a note, with:\n{"note":"likes tea"}', code: '1111', canAlways: true },
      answer: null,
    });
    expect(open.expiresAt - open.createdAt).toBe(APPROVAL_MS);
    expect(approvals.decideById(CHAT, open.id, 'once')).toBe(true);
    await expect(answer).resolves.toBe(true);
    const [closed] = interactions.forChat(CHAT);
    expect(closed).toMatchObject({ status: 'answered', answer: { via: 'window', choice: 'once' } });
    expect(closed.approval?.code).toBeNull();
  });

  it('records his typed code as his answer, and a typed NO as his no', async () => {
    const { interactions, ask, approvals } = setup();
    const first = ask();
    expect(approvals.answer(CHAT, 'YES 1111')).toBe('Allowed. Doing it now.');
    await expect(first).resolves.toBe(true);
    const second = ask();
    expect(approvals.answer(CHAT, 'no 2222')).toBe('OK, not done.');
    await expect(second).resolves.toBe(false);
    expect(interactions.forChat(CHAT).map(item => [item.status, item.answer?.via, item.answer?.choice])).toEqual([
      ['answered', 'typed-code', 'once'],
      ['denied', 'typed-code', 'deny'],
    ]);
  });

  it('closes on silence as expired, never as allowed, and a late click settles nothing', async () => {
    const { interactions, ask, approvals, advance } = setup();
    const answer = ask();
    advance(APPROVAL_MS + 1);
    expect(approvals.pending(CHAT)).toEqual([]);
    await expect(answer).resolves.toBe(false);
    expect(interactions.forChat(CHAT)[0]).toMatchObject({ status: 'expired', answer: null });
    expect(approvals.decideById(CHAT, 'int_aaaaaaaa01', 'once')).toBe(false);
    expect(approvals.answer(CHAT, 'YES 1111')).toMatch(/run out/);
    expect(interactions.forChat(CHAT)[0].status).toBe('expired');
  });

  it('takes the ask back when the turn is stopped', async () => {
    const { interactions, ask } = setup();
    const stop = new AbortController();
    const answer = ask(CHAT, false, stop.signal);
    stop.abort();
    await expect(answer).resolves.toBe(false);
    expect(interactions.forChat(CHAT)[0]).toMatchObject({ status: 'withdrawn', answer: null });
  });

  it('settles only a request of the chat the click came from, and "always" only where it was offered', async () => {
    const { interactions, ask, approvals } = setup();
    const answer = ask(CHAT, false);
    const { id } = interactions.forChat(CHAT)[0];
    expect(approvals.decideById(OTHER, id, 'once')).toBe(false);
    expect(approvals.decideById(CHAT, id, 'always')).toBe(false);
    expect(approvals.decideById(CHAT, 'int_notthere00', 'once')).toBe(false);
    expect(interactions.forChat(CHAT)[0].status).toBe('open');
    expect(approvals.decideById(CHAT, id, 'deny')).toBe(true);
    await expect(answer).resolves.toBe(false);
    expect(interactions.forChat(CHAT)[0]).toMatchObject({
      status: 'denied',
      answer: { via: 'window', choice: 'deny' },
    });
  });

  it('counts wrong codes for the conversation: three close everything waiting there, however many', async () => {
    const { interactions, ask, approvals } = setup();
    const first = ask();
    const second = ask();
    expect(approvals.answer(CHAT, 'YES 9999')).toMatch(/Check the last ask/);
    approvals.answer(CHAT, 'YES 9998');
    expect(interactions.forChat(CHAT).map(item => item.status)).toEqual(['open', 'open']);
    expect(approvals.answer(CHAT, 'YES 9997')).toMatch(/three times/);
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(interactions.forChat(CHAT).map(item => [item.status, item.answer?.choice])).toEqual([
      ['denied', 'wrong-codes'],
      ['denied', 'wrong-codes'],
    ]);
    // A new ask starts its own count
    const third = ask();
    approvals.answer(CHAT, 'YES 9999');
    approvals.answer(CHAT, 'YES 9998');
    expect(approvals.answer(CHAT, 'YES 3333')).toBe('Allowed. Doing it now.');
    await expect(third).resolves.toBe(true);
  });

  it('an ask goes on when its record cannot be kept: the typed code still answers, and nothing hangs', async () => {
    const told: string[] = [];
    const broken = new Approvals({
      tell: async (_conversation, text) => void told.push(text),
      code: () => '1111',
      record: {
        opened: () => {
          throw new Error('disk');
        },
        settled: () => {
          throw new Error('disk');
        },
      },
    });
    const answer = broken.ask(CHAT, 'Keep a note', new AbortController().signal);
    expect(told).toHaveLength(1);
    expect(broken.answer(CHAT, 'YES 1111')).toBe('Allowed. Doing it now.');
    await expect(answer).resolves.toBe(true);
  });

  it('withdraws what was open when Ava Brain starts again, and keeps the outcome of the rest', async () => {
    const { interactions, ask, approvals, store, time } = setup();
    const answered = ask();
    approvals.decideById(CHAT, 'int_aaaaaaaa01', 'once');
    await answered;
    void ask();
    const again = new InteractionsStore(store.database, time);
    expect(again.forChat(CHAT).map(item => item.status)).toEqual(['answered', 'withdrawn']);
    expect(interactions.forChat(CHAT)[1].approval?.code).toBeNull();
  });

  it('shows a chat only its own requests of the last day, and forgets them with the chat', async () => {
    const { interactions, ask, approvals, advance } = setup();
    void ask(CHAT);
    void ask(OTHER);
    expect(interactions.forChat(CHAT)).toHaveLength(1);
    approvals.decideById(CHAT, 'int_aaaaaaaa01', 'deny');
    advance(SHOWN_MS + 1);
    expect(interactions.forChat(CHAT)).toEqual([]);
    interactions.deleteChat(OTHER);
    expect(interactions.forChat(OTHER)).toEqual([]);
  });

  it('a request of his WhatsApp chat is not a window card', async () => {
    const { interactions, ask, approvals } = setup();
    void ask('wa:owner');
    expect(approvals.pending('wa:owner')).toHaveLength(1);
    expect(interactions.forChat('wa:owner')).toEqual([]);
  });
});

describe('The window’s answer route', () => {
  const route = (
    answerInteraction: (chat: string, id: string, choice: 'once' | 'job' | 'always' | 'deny', note?: string) => boolean,
  ) => interactionsRoutes({ assistant: { answerInteraction } })[0];
  const call = (handler: ReturnType<typeof route>['handler'], body: unknown) =>
    handler({ body } as Parameters<typeof handler>[0]);

  it('is for the window only, and passes his click on as it is', async () => {
    const seen: unknown[] = [];
    const answer = route((chat, id, choice, note) => {
      seen.push([chat, id, choice, note]);
      return true;
    });
    expect(answer.auth).toBe('desktop');
    const reply = await call(answer.handler, {
      requestId: 'rq_12345678',
      chatId: CHAT,
      id: 'int_aaaaaaaa01',
      choice: 'once',
    });
    expect(reply).toMatchObject({ kind: 'json', body: { ok: true, settled: true } });
    expect(seen).toEqual([[CHAT, 'int_aaaaaaaa01', 'once', undefined]]);
    // His note goes with his answer, whichever it is
    await call(answer.handler, {
      requestId: 'rq_12345679',
      chatId: CHAT,
      id: 'int_aaaaaaaa01',
      choice: 'deny',
      note: 'later',
    });
    await call(answer.handler, {
      requestId: 'rq_12345670',
      chatId: CHAT,
      id: 'int_aaaaaaaa01',
      choice: 'once',
      note: 'x',
    });
    expect(seen.slice(1)).toEqual([
      [CHAT, 'int_aaaaaaaa01', 'deny', 'later'],
      [CHAT, 'int_aaaaaaaa01', 'once', 'x'],
    ]);
  });

  it('refuses anything that is not a request id, a window chat or one of the three answers', async () => {
    const answer = route(() => true);
    const bad = [
      { requestId: 'rq_12345678', chatId: CHAT, id: '1111', choice: 'once' },
      { requestId: 'rq_12345678', chatId: 'wa:owner', id: 'int_aaaaaaaa01', choice: 'once' },
      { requestId: 'rq_12345678', chatId: CHAT, id: 'int_aaaaaaaa01', choice: 'yes' },
    ];
    for (const body of bad) await expect(call(answer.handler, body)).rejects.toThrow();
  });
});
