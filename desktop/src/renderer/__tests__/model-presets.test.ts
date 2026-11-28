import { describe, expect, it } from 'vitest';
import { checkModelSet } from '../../main/validate';
import { MODEL_PRESETS, modelFromForm, presetFor } from '../model-presets';

describe('model presets', () => {
  it('needs no key only for a model on this Mac', () => {
    for (const preset of MODEL_PRESETS.filter(item => !item.needsKey)) {
      expect(new URL(preset.baseUrl).hostname).toBe('127.0.0.1');
    }
    expect(presetFor('nope').provider).toBe('custom');
  });

  it('refuses an address that would send the key in the clear, or is not one', () => {
    expect(modelFromForm({ provider: 'custom', baseUrl: 'http://example.com/v1', model: 'm' })).toMatch(/https/);
    expect(modelFromForm({ provider: 'custom', baseUrl: 'nope', model: 'm' })).toMatch(/not a web address/);
    expect(modelFromForm({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: ' ' })).toMatch(/model/);
    expect(modelFromForm({ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama' })).toEqual({
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'llama',
    });
  });
});

describe('checkModelSet (main process)', () => {
  const model = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt' };
  it('passes a model and its key, trimmed, and null to forget', () => {
    expect(checkModelSet(model, ' sk-test ')).toEqual({ model, key: 'sk-test' });
    expect(checkModelSet(model, '')).toEqual({ model, key: undefined });
    expect(checkModelSet(null, undefined)).toEqual({ model: null });
  });
  it('refuses anything else from the window', () => {
    expect(checkModelSet({ ...model, extra: 1 }, undefined)).toBeNull();
    expect(checkModelSet({ ...model, baseUrl: 'file:///etc/passwd' }, undefined)).toBeNull();
    expect(checkModelSet({ ...model, baseUrl: 'http://example.com/v1' }, undefined)).toBeNull();
    expect(checkModelSet({ ...model, baseUrl: 'http://127.0.0.1:11434/v1' }, undefined)).not.toBeNull();
    expect(checkModelSet(model, 'sk with space')).toBeNull();
    expect(checkModelSet(model, 42)).toBeNull();
    expect(checkModelSet('x', undefined)).toBeNull();
  });
});
