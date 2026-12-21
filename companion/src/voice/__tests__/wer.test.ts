import { describe, expect, it } from 'vitest';
import { bestEngine, scoreEngines, wordErrorRate } from '../wer';

describe('word error rate (#42)', () => {
  it('counts substitutions, deletions and insertions against the words said', () => {
    expect(wordErrorRate('send the report today', 'send the report today')).toBe(0);
    expect(wordErrorRate('send the report today', 'send a report today')).toBe(0.25);
    expect(wordErrorRate('send the report today', 'send report')).toBe(0.5);
    expect(wordErrorRate('send the report', 'please send the report now')).toBeCloseTo(2 / 3);
  });

  it('ignores case and punctuation', () => {
    expect(wordErrorRate('Hello, Ava!', 'hello ava')).toBe(0);
  });

  it('picks the most accurate engine, the faster on a near tie', () => {
    const scores = scoreEngines([
      { engine: 'tiny', said: 'one two three four', heard: 'one too three', seconds: 0.1 },
      { engine: 'base', said: 'one two three four', heard: 'one two three four', seconds: 0.3, noisy: true },
      { engine: 'whisper', said: 'one two three four', heard: 'one two three four', seconds: 0.9 },
    ]);
    expect(scores.map(s => s.engine)).toEqual(['base', 'whisper', 'tiny']);
    expect(bestEngine(scores)).toBe('base');
    expect(scores[0].noisyWer).toBe(0);
    expect(scores[1].noisyWer).toBeNull();
  });
});
