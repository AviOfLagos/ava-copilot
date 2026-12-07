import { describe, expect, it, vi } from 'vitest';
import { desktopTurnRequestSchema, VOICE_MODEL_IDS } from '@protocol';
import { SMART_TURN_COMPONENT } from '../catalog';
import { TURN_RATE, TurnDetector, turnWindow } from '../turn';

const models = (installed: boolean) => ({ dir: '/data/voice-models', isInstalled: vi.fn(async () => installed) });

describe('whether he finished', () => {
  it('refuses before the model is here, with what to do', async () => {
    const load = vi.fn();
    const turn = new TurnDetector({ models: models(false), load });
    await expect(turn.complete(new Float32Array(16_000))).rejects.toThrow(/Settings › Voice/);
    expect(load).not.toHaveBeenCalled();
  });

  it('loads the checked model once and gives back how sure it is, between 0 and 1', async () => {
    const score = vi.fn(async () => 0.83);
    const load = vi.fn(async () => score);
    const turn = new TurnDetector({ models: models(true), load });
    expect(await turn.complete(new Float32Array(16_000).fill(0.1))).toBeCloseTo(0.83);
    expect(await turn.complete(new Float32Array(16_000).fill(0.1))).toBeCloseTo(0.83);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith('/data/voice-models/smart-turn/smart-turn-v3.2-cpu.onnx');
    score.mockResolvedValueOnce(7).mockResolvedValueOnce(Number.NaN);
    expect(await turn.complete(new Float32Array(10))).toBe(1);
    // Unsure is "maybe": the app then waits his usual pause
    expect(await turn.complete(new Float32Array(10))).toBe(0.5);
  });

  it('a failed load is tried again next time', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('broken'))
      .mockResolvedValueOnce(async () => 0.2);
    const turn = new TurnDetector({ models: models(true), load });
    await expect(turn.complete(new Float32Array(10))).rejects.toThrow('broken');
    expect(await turn.complete(new Float32Array(10))).toBeCloseTo(0.2);
  });
});

describe('the model’s window', () => {
  it('is the last 8 seconds, padded before with quiet, at zero mean and unit variance', () => {
    const short = turnWindow(Float32Array.from({ length: TURN_RATE }, (_, i) => Math.sin(i / 5)));
    expect(short.length).toBe(8 * TURN_RATE);
    const mean = short.reduce((sum, v) => sum + v, 0) / short.length;
    const variance = short.reduce((sum, v) => sum + (v - mean) ** 2, 0) / short.length;
    expect(Math.abs(mean)).toBeLessThan(1e-4);
    expect(variance).toBeCloseTo(1, 3);
    // The speech is at the end, the padding at the start
    expect(Math.abs(short[0] - short[1])).toBeLessThan(1e-6);
    const long = new Float32Array(10 * TURN_RATE);
    long[long.length - 1] = 1;
    expect(turnWindow(long).length).toBe(8 * TURN_RATE);
  });

  it('downloads on his confirmed click only, a pinned 9 MB file', () => {
    expect(VOICE_MODEL_IDS).toContain('smart-turn');
    expect(SMART_TURN_COMPONENT.files).toHaveLength(1);
    expect(SMART_TURN_COMPONENT.files[0].url).toMatch(/pipecat-ai\/smart-turn-v3\/resolve\/[0-9a-f]{40}\//);
    expect(desktopTurnRequestSchema.safeParse({ audio: 'x'.repeat(800_000) }).success).toBe(false);
  });
});
