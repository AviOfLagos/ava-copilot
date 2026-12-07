import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopSpeakRequestSchema, desktopVoiceDownloadRequestSchema, VOICE_MODEL_IDS } from '@protocol';
import { describe, expect, it, vi } from 'vitest';
import { APP_VOICE_CATALOG, KOKORO_COMPONENT } from '../catalog';
import { Speech, wav, SAMPLE_RATE } from '../speak';
import type { Render } from '../speak';

const models = (installed: boolean) => ({
  dir: mkdtempSync(join(tmpdir(), 'ava-speak-')),
  isInstalled: vi.fn(async () => installed),
});

// A tone of the given length, as the model would give it
const tone = (seconds: number) =>
  Float32Array.from({ length: Math.round(seconds * SAMPLE_RATE) }, (_, i) => 0.5 * Math.sin(i / 10));

describe('Ava’s natural voice', () => {
  it('refuses before the model is on this Mac, with what to do', async () => {
    const render = vi.fn<Render>();
    const speech = new Speech({ models: models(false), render });
    await expect(speech.speak('Hello there.', 'af_heart', 1)).rejects.toThrow(/Settings › Voice/);
    expect(render).not.toHaveBeenCalled();
  });

  it('speaks what the window sent and gives one WAV file at 24 kHz; a long text sentence by sentence', async () => {
    const render = vi.fn<Render>(async () => tone(0.5));
    const speech = new Speech({ models: models(true), render });
    await speech.speak('First one. Second one!', 'bf_emma', 1.2);
    expect(render.mock.calls.map(([request]) => request)).toEqual([
      { text: 'First one. Second one!', voice: 'bf_emma', speed: 1.2 },
    ]);
    render.mockClear();
    const audio = await speech.speak(`${'A sentence of some length here. '.repeat(8)}`, 'bf_emma', 1.2);
    expect(render.mock.calls.length).toBeGreaterThan(1);
    expect(audio.subarray(0, 4).toString()).toBe('RIFF');
    expect(audio.readUInt32LE(24)).toBe(24_000);
    // Two half-second pieces and a short breath between them
    expect(audio.readUInt32LE(40) / 2 / SAMPLE_RATE).toBeGreaterThan(1);
  });

  it('never plays a broken sentence as noise', async () => {
    const broken = new Float32Array(2400).fill(Number.NaN);
    const speech = new Speech({ models: models(true), render: async () => broken });
    await expect(speech.speak('Something.', 'af_heart', 1)).rejects.toThrow(/could not say/);
  });

  it('renders one request at a time, in order', async () => {
    const order: string[] = [];
    const render: Render = async ({ text }) => {
      order.push(`start ${text}`);
      await new Promise(resolve => setTimeout(resolve, 5));
      order.push(`end ${text}`);
      return tone(0.1);
    };
    const speech = new Speech({ models: models(true), render });
    await Promise.all([speech.speak('One.', 'af_heart', 1), speech.speak('Two.', 'af_heart', 1)]);
    expect(order).toEqual(['start One.', 'end One.', 'start Two.', 'end Two.']);
  });

  it('a failed sentence does not stop the next request', async () => {
    let calls = 0;
    const render: Render = async () => {
      calls++;
      if (calls === 1) throw new Error('boom');
      return tone(0.1);
    };
    const speech = new Speech({ models: models(true), render });
    await expect(speech.speak('One.', 'af_heart', 1)).rejects.toThrow('boom');
    await expect(speech.speak('Two.', 'af_heart', 1)).resolves.toBeInstanceOf(Buffer);
  });

  it('warm-up loads the model only when it is there, and never throws', async () => {
    const render = vi.fn<Render>(async () => {
      throw new Error('no');
    });
    await new Speech({ models: models(false), render }).warm();
    expect(render).not.toHaveBeenCalled();
    await new Speech({ models: models(true), render }).warm();
    expect(render).toHaveBeenCalledTimes(1);
  });
});

describe('the voice on the wire', () => {
  it('takes only Kokoro voices the app carries, a sane speed, and text of a sentence or two', () => {
    expect(desktopSpeakRequestSchema.safeParse({ text: 'Hi.', voice: 'af_heart', speed: 1 }).success).toBe(true);
    expect(desktopSpeakRequestSchema.safeParse({ text: 'Hi.', voice: '../etc', speed: 1 }).success).toBe(false);
    expect(desktopSpeakRequestSchema.safeParse({ text: 'Hi.', voice: 'af_heart', speed: 9 }).success).toBe(false);
    expect(desktopSpeakRequestSchema.safeParse({ text: '', voice: 'af_heart', speed: 1 }).success).toBe(false);
  });

  it('downloads Kokoro only on his confirmed click, from pinned files', () => {
    expect(VOICE_MODEL_IDS).toContain('kokoro');
    expect(desktopVoiceDownloadRequestSchema.safeParse({ id: 'kokoro' }).success).toBe(false);
    expect(desktopVoiceDownloadRequestSchema.safeParse({ id: 'kokoro', confirmed: true }).success).toBe(true);
    expect(APP_VOICE_CATALOG.kokoro).toBe(KOKORO_COMPONENT);
    for (const file of KOKORO_COMPONENT.files) {
      expect(file.url).toMatch(
        /^https:\/\/huggingface\.co\/onnx-community\/Kokoro-82M-v1\.0-ONNX\/resolve\/[0-9a-f]{40}\//,
      );
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    // What he is told before it starts: about 328 MB
    const bytes = KOKORO_COMPONENT.files.reduce((sum, file) => sum + file.bytes, 0);
    expect(Math.round(bytes / 1e6)).toBe(328);
  });
});

describe('wav', () => {
  it('clips loud samples instead of wrapping them', () => {
    const out = wav([Float32Array.from([2, -2, 0])]);
    expect(out.readInt16LE(44)).toBe(32767);
    expect(out.readInt16LE(46)).toBe(-32767);
    expect(out.readInt16LE(48)).toBe(0);
  });
});

describe('what the natural voice is given', () => {
  it('keeps a sentence whole, dots in numbers, versions and addresses included', async () => {
    const { speechPieces } = await import('../speak');
    expect(speechPieces('It costs 3.5 dollars.')).toEqual(['It costs 3.5 dollars.']);
    expect(speechPieces('Open example.com now, then try v1.2 today.')).toEqual([
      'Open example.com now, then try v1.2 today.',
    ]);
    // A long sentence from the window (up to 220 characters) is not cut at 90
    const long = `${'word '.repeat(40).trim()}.`;
    expect(speechPieces(long)).toEqual([long]);
    // Only a long text is cut, at sentence ends, never inside 3.5
    const page = `${'The price is 3.5 dollars today. '.repeat(10)}`.trim();
    expect(speechPieces(page).every(piece => !/\d\.$/.test(piece))).toBe(true);
    expect(speechPieces(' … ')).toEqual([]);
  });

  it('drops sentences asked for before he stopped her, and makes the ones after', async () => {
    const render = vi.fn<Render>(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      return tone(0.1);
    });
    const speech = new Speech({ models: models(true), render });
    const first = speech.speak('One.', 'af_heart', 1, 100);
    const stale = speech.speak('Two.', 'af_heart', 1, 101);
    speech.cancel(150);
    const next = speech.speak('Three.', 'af_heart', 1, 200);
    await first.catch(() => undefined);
    await expect(stale).rejects.toThrow(/stopped/);
    await expect(next).resolves.toBeInstanceOf(Buffer);
    expect(render.mock.calls.map(([request]) => request.text)).not.toContain('Two.');
  });
});
