import { describe, expect, it } from 'vitest';
import { checkModelSet } from '../../main/validate';
import { MODEL_PRESETS, modelChoices, modelFromForm, presetFor, retiringNote } from '../model-presets';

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

describe('model choices', () => {
  it('starts every cloud provider on a current model, never one being retired', () => {
    for (const preset of MODEL_PRESETS.filter(item => item.provider !== 'custom' && item.provider !== 'lmstudio')) {
      expect(preset.models.length).toBeGreaterThan(0);
      for (const model of preset.models) expect(retiringNote(model.id)).toBeNull();
    }
  });

  it('says when a kept model is being retired', () => {
    expect(retiringNote('gemini-2.5-flash')).toMatch(/Google/);
    expect(retiringNote('models/gemini-2.5-pro')).toMatch(/Google/);
    expect(retiringNote('google/gemini-2.5-flash')).toMatch(/Google/);
    expect(retiringNote('gemini-2.5-flash-lite')).toBeNull();
    expect(retiringNote('gpt-5-mini')).toMatch(/OpenAI/);
    expect(retiringNote('gpt-4o')).toMatch(/OpenAI/);
    expect(retiringNote('gpt-6.2-sol')).toBeNull();
    expect(retiringNote('claude-opus-5-5')).toBeNull();
  });

  it('adds what the provider lists after the top models, once, without retired or non-chat ones', () => {
    const gemini = presetFor('gemini');
    const ids = modelChoices(
      gemini,
      ['gemini-4-neon', 'gemini-9-test', 'gemini-2.5-flash', 'gemini-4-flash-tts', 'text-embedding-005'],
      ['gemini-9-test', 'gemini-3.1-pro-preview'],
    ).map(item => item.id);
    expect(ids.slice(0, gemini.models.length)).toEqual(gemini.models.map(item => item.id));
    expect(ids.slice(gemini.models.length)).toEqual(['gemini-3.1-pro-preview', 'gemini-9-test']);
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
