import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopVoiceDownloadRequestSchema, listenModelFor } from '@protocol';
import { describe, expect, it, vi } from 'vitest';
import type { AppVoiceCatalog } from '../catalog';
import { ListenModels } from '../models';
import { MAX_SECONDS, SAMPLE_RATE, samplesFromBase64, Transcriber, whisperLanguage } from '../transcribe';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
// A made-up host: nothing here reaches the network
const file = (path: string, body: string) => ({
  path,
  url: `https://models.example.com/${path}`,
  bytes: Buffer.byteLength(body),
  sha256: sha(body),
});
const BODIES: Record<string, string> = { 'config.json': '{"a":1}', 'onnx/model.onnx': 'weights' };
const catalog = {
  'moonshine-base': {
    id: 'moonshine-base',
    files: [file('config.json', BODIES['config.json']), file('onnx/model.onnx', BODIES['onnx/model.onnx'])],
  },
  'whisper-base': { id: 'whisper-base', files: [file('config.json', '{}')] },
  kokoro: { id: 'kokoro', files: [file('voices/af_heart.bin', 'style')] },
  'smart-turn': { id: 'smart-turn', files: [file('turn.onnx', 'turn')] },
} as unknown as AppVoiceCatalog;

const served = (bodies: Record<string, string>) =>
  vi.fn(async (url: string | URL | Request) => {
    const path = String(url).replace('https://models.example.com/', '');
    return path in bodies ? new Response(bodies[path]) : new Response('missing', { status: 404 });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

const settle = async (models: ListenModels) => {
  for (let i = 0; i < 100 && (await models.status()).some(m => m.downloading); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

const fresh = (fetcher: typeof globalThis.fetch) =>
  new ListenModels({ dir: mkdtempSync(join(tmpdir(), 'ava-voice-')), fetch: fetcher, catalog });

describe('speech models on this Mac', () => {
  it('fetches nothing until he asks, then checks every file and keeps it', async () => {
    const fetch = served(BODIES);
    const models = fresh(fetch);
    const before = await models.status();
    expect(before.find(m => m.id === 'moonshine-base')).toMatchObject({ installed: false, bytes: 14 });
    expect(fetch).not.toHaveBeenCalled();

    await models.download('moonshine-base');
    await settle(models);
    expect((await models.status()).find(m => m.id === 'moonshine-base')).toMatchObject({
      installed: true,
      error: null,
    });
    expect(readFileSync(join(models.dir, 'moonshine-base', 'onnx/model.onnx'), 'utf8')).toBe('weights');
    // A second click once it is there fetches nothing
    await models.download('moonshine-base');
    expect(fetch).toHaveBeenCalledTimes(2);
    // A new process reads the mark, not the network
    const again = new ListenModels({ dir: models.dir, fetch, catalog });
    expect(await again.isInstalled('moonshine-base')).toBe(true);
  });

  it('keeps nothing when a file does not match its checksum, and says so plainly', async () => {
    const models = fresh(served({ ...BODIES, 'onnx/model.onnx': 'tampered' }));
    await models.download('moonshine-base');
    await settle(models);
    const status = (await models.status()).find(m => m.id === 'moonshine-base')!;
    expect(status.installed).toBe(false);
    expect(status.error).toMatch(/checksum|bigger/);
    expect(existsSync(join(models.dir, 'moonshine-base'))).toBe(false);
  });

  it('reports a host that refuses, and forgets a model on request', async () => {
    const models = fresh(served({}));
    await models.download('moonshine-base');
    await settle(models);
    expect((await models.status())[0].error).toMatch(/answered 404/);

    const ok = fresh(served(BODIES));
    await ok.download('moonshine-base');
    await settle(ok);
    await ok.remove('moonshine-base');
    expect(await ok.isInstalled('moonshine-base')).toBe(false);
    expect(existsSync(join(ok.dir, 'moonshine-base'))).toBe(false);
  });

  it('needs his confirmation on the wire', () => {
    expect(desktopVoiceDownloadRequestSchema.safeParse({ id: 'moonshine-base' }).success).toBe(false);
    expect(desktopVoiceDownloadRequestSchema.safeParse({ id: 'moonshine-base', confirmed: true }).success).toBe(true);
  });
});

describe('writing his words down', () => {
  const installed = async () => {
    const models = fresh(served(BODIES));
    await models.download('moonshine-base');
    await settle(models);
    return models;
  };

  it('refuses before the model is here, and refuses more than a minute', async () => {
    const models = fresh(served(BODIES));
    const load = vi.fn();
    await expect(
      new Transcriber({ models, load }).transcribe('moonshine-base', new Float32Array(10), 'en'),
    ).rejects.toThrow(/not on this Mac/);
    const ready = await installed();
    const long = new Float32Array(SAMPLE_RATE * MAX_SECONDS + 1);
    await expect(new Transcriber({ models: ready, load }).transcribe('moonshine-base', long, 'en')).rejects.toThrow(
      /longer than a minute/,
    );
    expect(load).not.toHaveBeenCalled();
  });

  it('loads the model once, from the checked folder, and gives Whisper his language', async () => {
    const models = await installed();
    const recognize = vi.fn(async () => ({ text: '  hello there ' }));
    const load = vi.fn(async () => recognize);
    const transcriber = new Transcriber({ models, load });
    expect(await transcriber.transcribe('moonshine-base', new Float32Array(16), 'en-US')).toBe('hello there');
    expect(await transcriber.transcribe('moonshine-base', new Float32Array(16), 'en-US')).toBe('hello there');
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(models.dir, 'moonshine-base');
    expect(recognize).toHaveBeenLastCalledWith(expect.any(Float32Array), {});
    expect(whisperLanguage('pt-BR')).toBe('pt');
    expect(listenModelFor('en-GB')).toBe('moonshine-base');
    expect(listenModelFor('zh-TW')).toBe('whisper-base');
  });

  it('reads the window’s samples', () => {
    const samples = new Float32Array([0, 0.5, -0.25]);
    const base64 = Buffer.from(samples.buffer).toString('base64');
    expect(Array.from(samplesFromBase64(base64))).toEqual([0, 0.5, -0.25]);
    expect(() => samplesFromBase64(Buffer.from([1, 2, 3]).toString('base64'))).toThrow(/not valid/);
  });
});

describe('a double click on Download', () => {
  it('starts one download, not two writing the same folder', async () => {
    const fetch = served(BODIES);
    const models = fresh(fetch);
    await Promise.all([models.download('moonshine-base'), models.download('moonshine-base')]);
    await settle(models);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await models.isInstalled('moonshine-base')).toBe(true);
  });
});
