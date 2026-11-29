import { describe, expect, it } from 'vitest';
import { sentenceAt, shareBefore } from '../position';

describe('reading position', () => {
  const sentences = ['One two.', 'Three four five.', 'Six.'];

  it('turns a sentence into a place and the place back into the sentence', () => {
    for (let index = 0; index < sentences.length; index++) {
      expect(sentenceAt(sentences, shareBefore(sentences, index))).toBe(index);
    }
  });

  it('stays on the last sentence at the very end, and on the first with nothing to read', () => {
    expect(sentenceAt(sentences, 1)).toBe(2);
    expect(sentenceAt([], 0.5)).toBe(0);
    expect(shareBefore([], 0)).toBe(0);
  });
});
