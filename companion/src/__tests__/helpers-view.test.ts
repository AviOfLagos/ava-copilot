import { describe, expect, it } from 'vitest';
import { AvaStore } from '../assistant/store';
import { helpersRoutes } from '../helpers/routes';
import type { Helper } from '../helpers/store';
import { canLine, SHOWN_MS, shownHelpers } from '../helpers/view';

const helper = (over: Partial<Helper> = {}): Helper => ({
  id: 'hp_00000001',
  parentChat: 'dc_abcdefgh12',
  title: 'Find a dentist',
  job: 'Find three dentists.',
  envelope: ['read_web_page'],
  status: 'working',
  startedAt: 1000,
  endedAt: null,
  report: null,
  readWeb: false,
  readPrivate: false,
  hisWords: '',
  knowsHim: false,
  ...over,
});

describe('A helper as the window shows it', () => {
  it('says what it can and can’t do in Ava Brain’s own words, from its tools', () => {
    const reads = canLine(['read_web_page', 'recall']);
    expect(reads.can).toMatch(/^can /);
    expect(reads.cant).toBe('can’t send, book or pay');
    expect(canLine(['send_whatsapp']).cant).toMatch(/asks you before/);
    expect(canLine(['use_connector']).cant).toMatch(/asks you before/);
  });

  it('shows the ones at work and those ended within a day, with when a request was asked', () => {
    const now = 10 * SHOWN_MS;
    const views = shownHelpers(
      [
        helper(),
        helper({ id: 'hp_00000002', status: 'done', endedAt: now - 1000 }),
        helper({ id: 'hp_00000003', status: 'done', endedAt: now - SHOWN_MS - 1 }),
      ],
      new Map([['hp_00000001', 4242]]),
      now,
    );
    expect(views.map(view => view.id)).toEqual(['hp_00000001', 'hp_00000002']);
    expect(views[0]).toMatchObject({ needsYou: true, askedAt: 4242 });
    expect(views[1]).toMatchObject({ needsYou: false, askedAt: null });
  });
});

describe('Helper routes', () => {
  function setup() {
    const store = new AvaStore(':memory:');
    const calls: string[] = [];
    const mine = helper({ status: 'done', endedAt: 2000, report: 'Three found.' });
    const routes = helpersRoutes({
      helpers: {
        forChat: chatId => (chatId === mine.parentChat ? [mine] : []),
        stop: id => {
          calls.push(`stop ${id}`);
          return true;
        },
        stopAll: chatId => {
          calls.push(`stopAll ${chatId}`);
          return 2;
        },
        message: (chatId, id, text, turn) => {
          calls.push(`message ${id} ${text} his=${turn.userText}`);
          return { ok: true, status: 'working' };
        },
      },
      store,
      waiting: () => new Map(),
    });
    const call = async (name: string, body: unknown) => {
      const route = routes.find(item => item.name === name)!;
      const reply = await route.handler({ body } as never);
      return (reply as { body: Record<string, unknown> }).body;
    };
    return { store, calls, call, routes };
  }
  const requestId = 'rq_12345678';

  it('are the window’s only, and none can answer a request', () => {
    const { routes } = setup();
    expect(routes.map(route => route.auth)).toEqual(['desktop', 'desktop', 'desktop']);
    expect(routes.map(route => route.name).sort()).toEqual(['helpers.get', 'helpers.message', 'helpers.stop']);
  });

  it('open a helper of this chat only', async () => {
    const { store, call } = setup();
    store.add('hp:hp_00000001', { role: 'user', text: 'Find three dentists.', at: 1 });
    store.add('hp:hp_00000001', { role: 'assistant', text: 'Three found.', at: 2 });
    const got = await call('helpers.get', { chatId: 'dc_abcdefgh12', id: 'hp_00000001' });
    expect(got).toMatchObject({
      helper: { title: 'Find a dentist', status: 'done' },
      job: 'Find three dentists.',
      messages: [
        { role: 'chat', text: 'Find three dentists.' },
        { role: 'helper', text: 'Three found.' },
      ],
    });
    await expect(call('helpers.get', { chatId: 'dc_zzzzzzzz99', id: 'hp_00000001' })).rejects.toThrow(
      /not in this chat/,
    );
  });

  it('stop one or all, and send his words as his', async () => {
    const { calls, call } = setup();
    await call('helpers.stop', { requestId, chatId: 'dc_abcdefgh12', id: 'hp_00000001' });
    await call('helpers.stop', { requestId, chatId: 'dc_abcdefgh12' });
    await call('helpers.message', {
      requestId,
      chatId: 'dc_abcdefgh12',
      id: 'hp_00000001',
      text: 'See https://a.example',
    });
    await expect(
      call('helpers.message', { requestId, chatId: 'dc_zzzzzzzz99', id: 'hp_00000001', text: 'x' }),
    ).rejects.toThrow(/not in this chat/);
    expect(calls).toEqual([
      'stop hp_00000001',
      'stopAll dc_abcdefgh12',
      'message hp_00000001 See https://a.example his=See https://a.example',
    ]);
  });
});
