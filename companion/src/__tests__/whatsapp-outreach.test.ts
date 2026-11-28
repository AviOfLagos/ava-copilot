import { afterEach, describe, expect, it } from 'vitest';
import { memoryLogger } from '../log';
import type { WaDriver, WaEvents, WaIncoming } from '../whatsapp/driver';
import { OWN_MARK, WhatsAppService } from '../whatsapp/service';
import { asksToStop, numberIn, OUTREACH_SENDS_PER_HOUR, RELAY_MS } from '../whatsapp/outreach';
import { tempDir } from './helpers';

// Messages to other people on his say-so (#206): his phonebook's names, "stop" honoured, replies kept for him.

const ME = '2348011111111';
const SELF = `${ME}@c.us`;
const TUNDE = '2348033334444';
const TUNDE_LID = '55555@lid';

class FakeDriver implements Partial<WaDriver> {
  events: WaEvents | null = null;
  sent: { chatId: string; text: string }[] = [];
  next = 0;
  async start(events: WaEvents) {
    this.events = events;
  }
  async sendText(chatId: string, text: string) {
    this.sent.push({ chatId, text: text.replaceAll(OWN_MARK, '') });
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

async function linked() {
  const dir = tempDir();
  dirs.push(dir);
  let now = 1_000_000;
  const driver = new FakeDriver();
  const service = new WhatsAppService({
    dataDir: dir.path,
    log: memoryLogger(),
    driver: () => driver as unknown as WaDriver,
    findBrowser: () => null,
    now: () => now,
    limitPerHour: 100,
  });
  await service.init();
  service.setQuietHours('00:00', '00:00');
  await service.link();
  driver.events!.ready({ number: ME, selfIds: [SELF] });
  driver.events!.contacts?.([
    { number: TUNDE, name: 'Tunde Bakare' },
    { number: '2348055556666', name: 'Tunde Ade' },
    { number: '2348077778888', name: 'Kemi' },
  ]);
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  return { driver, service, settle, advance: (ms: number) => void (now += ms) };
}

const send = (service: WhatsAppService, number: string, text = 'The meeting moved to 4') =>
  service.outreachRequest({ action: 'send', number, name: 'Tunde Bakare', text });

describe('Messaging others (#206)', () => {
  it('finds people by the names in his phonebook, or by number', async () => {
    const { service } = await linked();
    const find = async (query: string) =>
      (await service.outreachRequest({ action: 'find', query })).map(contact => contact.name);
    expect(await find('tunde')).toEqual(['Tunde Bakare', 'Tunde Ade']);
    expect(await find('Tunde Bakare')).toEqual(['Tunde Bakare']);
    expect(await find('kemi')).toEqual(['Kemi']);
    expect(await find('+234 803 333 4444')).toEqual(['Tunde Bakare']);
    expect(await find('nobody')).toEqual([]);
  });

  it('sends, then passes on what they write back for a few days, and never answers them', async () => {
    const { driver, service, settle, advance } = await linked();
    // Ava on a number of her own (his phone set): on his own account their words are already in his WhatsApp
    service.setOwner('2348022222222');
    await send(service, TUNDE);
    expect(driver.sent).toEqual([{ chatId: `${TUNDE}@c.us`, text: 'The meeting moved to 4' }]);
    // Not one of her messages to him: "delete that" never reaches Tunde's chat
    await expect(service.revise({ action: 'delete' })).rejects.toThrow();
    // Their reply comes from a @lid chat, with their number beside it
    driver.deliver({ id: 'r1', chatId: TUNDE_LID, fromMe: false, body: 'Fine, see you at 4', senderNumber: TUNDE });
    await settle();
    expect(service.outreachPull().map(message => [message.name, message.text])).toEqual([
      ['Tunde Bakare', 'Fine, see you at 4'],
    ]);
    expect(service.pull()).toEqual([]);
    expect(driver.sent).toHaveLength(1);
    service.outreachAck(['r1']);
    // Long after her last message, their words are not kept
    advance(RELAY_MS + 1);
    driver.deliver({ id: 'r2', chatId: TUNDE_LID, fromMe: false, body: 'Hello?', senderNumber: TUNDE });
    await settle();
    expect(service.outreachPull()).toEqual([]);
    // A "stop" still counts after the window
    driver.deliver({ id: 'r3', chatId: TUNDE_LID, fromMe: false, body: 'Don’t message me again', senderNumber: TUNDE });
    await settle();
    await expect(send(service, TUNDE)).rejects.toThrow(/asked Ava to stop/);
  });

  it('never writes again to someone who asked her to stop, and tells him', async () => {
    const { driver, service, settle } = await linked();
    service.setOwner('2348022222222');
    await send(service, TUNDE);
    driver.deliver({ id: 's1', chatId: `${TUNDE}@c.us`, fromMe: false, body: 'STOP', senderNumber: TUNDE });
    await settle();
    expect(driver.sent.at(-1)?.text).toMatch(/asked Ava to stop/);
    await expect(send(service, TUNDE)).rejects.toThrow(/asked Ava to stop/);
    expect((await service.outreachRequest({ action: 'find', query: 'Tunde Bakare' }))[0].stopped).toBe(true);
  });

  it('relays nothing on his own account, and forgets the phonebook when unlinked', async () => {
    const { driver, service, settle } = await linked();
    await send(service, TUNDE);
    driver.deliver({ id: 'o1', chatId: `${TUNDE}@c.us`, fromMe: false, body: 'ok', senderNumber: TUNDE });
    await settle();
    expect(service.outreachPull()).toEqual([]);
    await service.unlink();
    expect(await service.outreachRequest({ action: 'find', query: 'Kemi' })).toEqual([]);
  });

  it('refuses his own number and keeps to the hourly limit for others', async () => {
    const { service } = await linked();
    await expect(send(service, ME)).rejects.toThrow(/yours or Ava/);
    for (let i = 0; i < OUTREACH_SENDS_PER_HOUR; i++) await send(service, `23480${String(10000000 + i)}`);
    await expect(send(service, TUNDE)).rejects.toThrow(/in the last hour/);
  });

  it('reads a number and a request to stop', () => {
    expect(numberIn('+234 (803) 333-4444')).toBe(TUNDE);
    expect(numberIn('Tunde 0803')).toBeNull();
    expect(numberIn('0803 333 4444')).toBeNull();
    expect(asksToStop('Stop.')).toBe(true);
    expect(asksToStop('please stop messaging me')).toBe(true);
    for (const text of [
      'stop please',
      'Please stop',
      'stop sending me messages',
      'remove me',
      'pare de me mandar mensagem',
    ]) {
      expect(asksToStop(text)).toBe(true);
    }
    expect(asksToStop("I can't stop by today, sorry")).toBe(false);
  });
});
