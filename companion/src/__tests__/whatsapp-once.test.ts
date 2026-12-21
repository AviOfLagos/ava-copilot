import { afterEach, describe, expect, it } from 'vitest';
import { memoryLogger } from '../log';
import type { WaDriver, WaEvents, WaVoice } from '../whatsapp/driver';
import { WhatsAppService } from '../whatsapp/service';
import { tempDir } from './helpers';

// #41: the extension's background can stop after Ava Brain sent an answer but before it heard back. It then sends
// the same answer again under the same key, maybe in words where the first was a voice note: sent once, not twice.

const ME = '2348011111111';
const SELF = `${ME}@c.us`;
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(40)]);

class FakeDriver implements WaDriver {
  events: WaEvents | null = null;
  sent: string[] = [];
  voices: WaVoice[] = [];
  failNext = false;
  // A voice note that takes its time, released by the test
  hold: Promise<void> | null = null;
  private next = 0;

  async start(events: WaEvents) {
    this.events = events;
  }
  async sendText(_chatId: string, text: string) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('socket closed');
    }
    this.sent.push(text);
    return `sent-${++this.next}`;
  }
  async sendVoice(_chatId: string, voice: WaVoice) {
    await this.hold;
    this.voices.push(voice);
    return `voice-${++this.next}`;
  }
  async stop() {}
}

const dirs: { remove: () => void }[] = [];
afterEach(() => {
  while (dirs.length) dirs.pop()!.remove();
});

async function linked(dir = tempDir()) {
  if (!dirs.includes(dir)) dirs.push(dir);
  let now = 1_000_000;
  const driver = new FakeDriver();
  const service = new WhatsAppService({
    dataDir: dir.path,
    log: memoryLogger(),
    driver: () => driver,
    findBrowser: () => null,
    now: () => now,
  });
  await service.init();
  service.setQuietHours('00:00', '00:00');
  await service.link();
  driver.events!.ready({ number: ME, selfIds: [SELF] });
  return { dir, driver, service, advance: (ms: number) => void (now += ms) };
}

const words = (once?: string) => ({ text: 'Here, all good.', kind: 'reply' as const, ...(once ? { once } : {}) });
const voice = (once?: string) => ({ audio: OGG.toString('base64'), seconds: 3, kind: 'reply' as const, once });

describe('an answer under a key goes once (#41)', () => {
  it('words sent again under the same key are skipped', async () => {
    const { driver, service } = await linked();
    expect((await service.send(words('answer:t1:2'))).duplicate).toBe(false);
    const again = await service.send(words('answer:t1:2'));
    expect(again).toMatchObject({ duplicate: true, messageId: null });
    expect(driver.sent).toHaveLength(1);
    // Another answer, and a send with no key, go as before
    await service.send(words('answer:t1:4'));
    await service.send(words());
    await service.send(words());
    expect(driver.sent).toHaveLength(4);
  });

  it('a voice note that went is not followed by the same answer in words', async () => {
    const { driver, service } = await linked();
    await service.sendVoice(voice('answer:t1:2'));
    expect((await service.send(words('answer:t1:2'))).duplicate).toBe(true);
    expect(driver.voices).toHaveLength(1);
    expect(driver.sent).toEqual([]);
  });

  it('words sent while the voice note is still going wait for it, then are skipped', async () => {
    const { driver, service } = await linked();
    let release = () => {};
    driver.hold = new Promise(resolve => (release = resolve));
    const first = service.sendVoice(voice('answer:t1:2'));
    const second = service.send(words('answer:t1:2'));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(driver.sent).toEqual([]);
    release();
    await first;
    expect((await second).duplicate).toBe(true);
    expect(driver.sent).toEqual([]);
  });

  it('a send that failed is not remembered: the next try goes', async () => {
    const { driver, service } = await linked();
    driver.failNext = true;
    await expect(service.send(words('answer:t1:2'))).rejects.toThrow();
    expect((await service.send(words('answer:t1:2'))).duplicate).toBe(false);
    expect(driver.sent).toHaveLength(1);
  });

  it('is kept on disk across an Ava Brain restart, for a day', async () => {
    const first = await linked();
    await first.service.send(words('answer:t1:2'));
    const next = await linked(first.dir);
    expect((await next.service.send(words('answer:t1:2'))).duplicate).toBe(true);
    expect(next.driver.sent).toEqual([]);
    next.advance(25 * 60 * 60_000);
    expect((await next.service.send(words('answer:t1:2'))).duplicate).toBe(false);
  });
});
