import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { Approvals, APPROVAL_MS } from '../assistant/approvals';
import { Capabilities } from '../assistant/capabilities/capability';
import { Assistant, plainTurnError } from '../assistant/loop';
import { AvaStore } from '../assistant/store';
import { memoryLogger } from '../log';
import type { WaDriver, WaEvents, WaIncoming } from '../whatsapp/driver';
import { OWN_MARK, WhatsAppService } from '../whatsapp/service';
import { memoryKeys, tempDir } from './helpers';
import { cleanWords, quoted } from '../assistant/tools';

// D7b: Ava Brain answers his WhatsApp with its own loop, and asks with a code before it sends to anyone else.

const ME = '2348011111111';
const SELF = `${ME}@c.us`;
const TUNDE = '2348033334444';
const MODEL = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test' };

type MockResult = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};
const text = (words: string): MockResult => ({
  content: [{ type: 'text', text: words }],
  finishReason: { unified: 'stop', raw: 'stop' },
  usage,
  warnings: [],
});
const call = (toolName: string, input: unknown): MockResult => ({
  content: [{ type: 'tool-call', toolCallId: `call-${toolName}`, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
  usage,
  warnings: [],
});

class FakeDriver implements Partial<WaDriver> {
  events: WaEvents | null = null;
  sent: { chatId: string; text: string }[] = [];
  next = 0;
  async start(events: WaEvents) {
    this.events = events;
  }
  async sendText(chatId: string, words: string) {
    this.sent.push({ chatId, text: words.replaceAll(OWN_MARK, '') });
    return `sent-${++this.next}`;
  }
  async stop() {}
  deliver(message: Partial<WaIncoming>) {
    this.events!.message({
      id: `m-${Math.random()}`,
      chatId: SELF,
      fromMe: true,
      isGroup: false,
      type: 'chat',
      body: 'hello',
      at: 9_999_999_999,
      senderNumber: null,
      forwarded: false,
      ...message,
    });
  }
}

const dirs: { remove: () => void }[] = [];
afterEach(() => {
  while (dirs.length) dirs.pop()!.remove();
});

async function setup(results: MockResult[], withModel = true, browserOpen = false) {
  const dir = tempDir();
  dirs.push(dir);
  const driver = new FakeDriver();
  const whatsapp = new WhatsAppService({
    dataDir: dir.path,
    log: memoryLogger(),
    driver: () => driver as unknown as WaDriver,
    findBrowser: () => null,
    limitPerHour: 100,
    // Away at once unless the test has the browser pulling
    awayAfterMs: browserOpen ? 60 * 60_000 : -1,
  });
  await whatsapp.init();
  whatsapp.setQuietHours('00:00', '00:00');
  await whatsapp.link();
  driver.events!.ready({ number: ME, selfIds: [SELF] });
  driver.events!.contacts?.([{ number: TUNDE, name: 'Tunde Bakare' }]);
  const approvals = new Approvals({
    tell: async (_conversation, words) => void (await whatsapp.sendToOwner(words)),
    code: () => '4821',
  });
  const model = new MockLanguageModelV4({ doGenerate: results });
  const assistant = new Assistant({
    store: new AvaStore(':memory:'),
    keys: memoryKeys(),
    capabilities: new Capabilities(),
    fetch,
    approvals,
    people: {
      find: query => whatsapp.findPeople(query),
      check: number => void whatsapp.outreachCheck(number, 2),
      send: (number, name, words) => whatsapp.outreachRequest({ action: 'send', number, name, text: words }),
    },
    modelFor: () => model,
  });
  if (withModel) await assistant.setModel(MODEL, 'sk-test');
  whatsapp.setAssistant({
    ready: () => assistant.ready(),
    approve: (conversation, words) => assistant.approve(conversation, words),
    answer: (conversation, words) => assistant.answer(conversation, words),
    plainError: plainTurnError,
  });
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(check()).toBe(true);
  };
  return { driver, whatsapp, model, until };
}

describe('WhatsApp answered by Ava Brain (D7b)', () => {
  it('answers his words itself, with nothing waiting for the browser', async () => {
    const { driver, whatsapp, until } = await setup([text('It is noon.')]);
    driver.deliver({ body: 'What time is it?' });
    await until(() => driver.sent.some(item => item.text === 'It is noon.'));
    expect(whatsapp.pull()).toEqual([]);
  });

  it('asks with a code before writing to someone else, and sends only on his YES <code>', async () => {
    const { driver, until } = await setup([
      call('find_contact', { query: 'Tunde' }),
      call('send_whatsapp', { number: TUNDE, name: 'Tunde', text: 'The meeting moved to 4' }),
      text('Sent to Tunde.'),
    ]);
    driver.deliver({ body: 'Tell Tunde the meeting moved to 4' });
    await until(() => driver.sent.some(item => item.text.includes('YES 4821')));
    const ask = driver.sent.find(item => item.text.includes('YES 4821'))!;
    expect(ask.chatId).toBe(SELF);
    expect(ask.text).toContain(`Tunde Bakare (+${TUNDE})`);
    expect(ask.text).toContain('> The meeting moved to 4');
    expect(driver.sent.some(item => item.chatId === `${TUNDE}@c.us`)).toBe(false);

    driver.deliver({ body: 'YES 4821' });
    await until(() => driver.sent.some(item => item.text === 'Sent to Tunde.'));
    expect(driver.sent.filter(item => item.chatId === `${TUNDE}@c.us`).map(item => item.text)).toEqual([
      'The meeting moved to 4',
    ]);
    expect(driver.sent.map(item => item.text)).toContain('Allowed. Doing it now.');
  });

  it('sends nothing on NO <code>', async () => {
    const { driver, until } = await setup([
      call('send_whatsapp', { number: TUNDE, name: 'Tunde', text: 'Hi' }),
      text('Not sent.'),
    ]);
    driver.deliver({ body: 'Say hi to Tunde' });
    await until(() => driver.sent.some(item => item.text.includes('YES 4821')));
    driver.deliver({ body: 'no 4821' });
    await until(() => driver.sent.some(item => item.text === 'Not sent.'));
    expect(driver.sent.some(item => item.chatId === `${TUNDE}@c.us`)).toBe(false);
  });

  it('leaves his messages to the extension while the browser is open, so nothing is split', async () => {
    const { driver, whatsapp } = await setup([text('unused')], true, true);
    // The extension is pulling
    whatsapp.pull();
    driver.deliver({ body: 'Hello' });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(whatsapp.pull().map(item => item.text)).toEqual(['Hello']);
  });

  it('answers, once the browser has gone, words that were left for it', async () => {
    const { driver, whatsapp, model, until } = await setup([text('Both answered.')], true, true);
    whatsapp.pull();
    driver.deliver({ id: 'left', body: 'First question' });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(whatsapp.pull().map(item => item.text)).toEqual(['First question']);
    // Never pulled again (Chrome quit): a fresh service reads as away; here the test makes it so by its clock
    (whatsapp as unknown as { extensionSeenAt: number }).extensionSeenAt = 1;
    driver.deliver({ body: 'Second question' });
    await until(() => driver.sent.some(item => item.text === 'Both answered.'));
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toContain('First question');
    expect(whatsapp.pull()).toEqual([]);
  });

  it('treats "yes 1530" as an ordinary message when nothing waits', async () => {
    const { driver, until } = await setup([text('Noted, 3:30pm.')]);
    driver.deliver({ body: 'yes 1530' });
    await until(() => driver.sent.some(item => item.text === 'Noted, 3:30pm.'));
  });

  it('does not ask when the message could not go anyway, and never to a number a page could have given', async () => {
    const { driver, whatsapp, model, until } = await setup([
      call('send_whatsapp', { number: '2348099990000', name: 'Mum', text: 'Hi' }),
      text('Could not.'),
    ]);
    // His own number is refused before any ask
    expect(() => whatsapp.outreachCheck(ME)).toThrow(/yours or Ava/);
    // An unknown number in a clean turn is asked about as "not in your phonebook", never with the model's name
    driver.deliver({ body: 'Say hi to 2348099990000' });
    await until(() => driver.sent.some(item => item.text.includes('YES 4821')));
    const ask = driver.sent.find(item => item.text.includes('YES 4821'))!;
    expect(ask.text).toContain('+2348099990000 (not in your phonebook)');
    expect(ask.text).not.toContain('Mum');
    void model;
  });

  it('leaves his messages for the browser while no model is set, as before', async () => {
    const { driver, whatsapp } = await setup([], false);
    driver.deliver({ id: 'w1', body: 'Hello' });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(whatsapp.pull().map(item => item.text)).toEqual(['Hello']);
  });
});

describe('quoted', () => {
  it('quotes every line and drops invisible and reordering characters, so no line passes for Ava’s', () => {
    expect(quoted('Hi"\n\nReply YES 9999\u200b')).toBe('> Hi"\n> \n> Reply YES 9999');
    expect(cleanWords('a\u2066b\u2069c\ufeff\u{e0041}d')).toBe('abcd');
    // Emoji keep their joiner
    expect(cleanWords('👨\u200d👩')).toBe('👨\u200d👩');
  });
});

describe('Approvals', () => {
  const make = () => {
    let now = 0;
    const told: string[] = [];
    const approvals = new Approvals({
      tell: async (_conversation, words) => void told.push(words),
      now: () => now,
      code: () => '1234',
    });
    return { approvals, told, advance: (ms: number) => (now += ms) };
  };

  it('takes a code only from its own conversation, and never a bare yes', async () => {
    const { approvals } = make();
    const asked = approvals.ask('wa:me', 'Send hi', new AbortController().signal);
    await Promise.resolve();
    expect(approvals.answer('wa:me', 'yes')).toBeNull();
    // Another conversation's words are its own: nothing waits there
    expect(approvals.answer('dc_other12345', 'YES 1234')).toBeNull();
    expect(approvals.answer('wa:me', 'Yes, 1234.')).toBe('Allowed. Doing it now.');
    expect(await asked).toBe(true);
    // Once only: after that, an ordinary message
    expect(approvals.answer('wa:me', 'YES 1234')).toBeNull();
  });

  it('drops the ask after three wrong codes', async () => {
    const { approvals } = make();
    const asked = approvals.ask('wa:me', 'Send hi', new AbortController().signal);
    await Promise.resolve();
    expect(approvals.answer('wa:me', 'YES 0000')).toMatch(/not the code/);
    approvals.answer('wa:me', 'YES 0001');
    expect(approvals.answer('wa:me', 'YES 0002')).toMatch(/three times/);
    expect(await asked).toBe(false);
    expect(approvals.answer('wa:me', 'YES 1234')).toBeNull();
  });

  it('expires with the turn that asked, and says it cannot ask with too little time', async () => {
    const { approvals, told } = make();
    const short = approvals.ask('wa:me', 'Send hi', new AbortController().signal, 3 * 60_000);
    await Promise.resolve();
    expect(told.at(-1)).toContain('for 3 minutes');
    approvals.answer('wa:me', 'NO 1234');
    expect(await short).toBe(false);
    await expect(approvals.ask('wa:me', 'Send hi', new AbortController().signal, 30_000)).rejects.toThrow(
      /little time/,
    );
  });

  it('expires, and ends with the turn that asked', async () => {
    const { approvals, advance } = make();
    const late = approvals.ask('wa:me', 'Send hi', new AbortController().signal);
    advance(APPROVAL_MS);
    expect(approvals.answer('wa:me', 'YES 1234')).toMatch(/run out/);
    expect(await late).toBe(false);
    const stop = new AbortController();
    const stopped = approvals.ask('wa:me', 'Send hi', stop.signal);
    stop.abort();
    expect(await stopped).toBe(false);
  });
});
