/**
 * Where a reading has got to, as a share of its letters: an engine that plays sound can say how far it is, and this
 * turns that into the sentence being heard, and a sentence back into a place to start from. Spaces are not counted,
 * so engines that split the same words differently agree.
 */

export const weight = (text: string): number => text.replace(/\s+/g, '').length;

const total = (sentences: string[]): number => sentences.reduce((sum, sentence) => sum + weight(sentence), 0);

/** The share of the reading that comes before sentence `index`, from 0 to 1. */
export function shareBefore(sentences: string[], index: number): number {
  const all = total(sentences);
  return all ? total(sentences.slice(0, index)) / all : 0;
}

/** The sentence heard at `share` of the reading; a share on a boundary is the sentence that starts there. */
export function sentenceAt(sentences: string[], share: number): number {
  const at = Math.round(share * total(sentences));
  let end = 0;
  for (let index = 0; index < sentences.length; index++) {
    end += weight(sentences[index]);
    if (at < end) return index;
  }
  return Math.max(0, sentences.length - 1);
}
