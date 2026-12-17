import { describe, expect, it } from 'vitest';
import { modelChoices, presetFor, takesNoTools } from '../model-presets';

describe('Models that take no tools', () => {
  it('are marked in the picker', () => {
    expect(takesNoTools('gemma3:4b')).toBe(true);
    expect(takesNoTools('library/gemma2')).toBe(true);
    expect(takesNoTools('qwen3.8')).toBe(false);
    expect(takesNoTools('llama3.1:8b')).toBe(false);
    const labels = modelChoices(presetFor('ollama'), ['gemma3:4b', 'qwen3:8b']).map(choice => choice.label);
    expect(labels).toContain('gemma3:4b · talks only, no tools');
    expect(labels).toContain('qwen3:8b');
  });
});
