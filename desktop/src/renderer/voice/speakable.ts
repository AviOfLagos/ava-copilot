import { splitSentences } from '@voice-text';

/**
 * What Ava's answer sounds like read out (docs/desktop-voice.md, V1): the words, without markdown marks, links or
 * code. Pure, so it is tested without a window.
 */

export type ReadAloud = 'off' | 'voice' | 'always';

export function speakable(text: string): string {
  return (
    text
      // Code is shown, not read
      .replace(/```[\s\S]*?(```|$)/g, ' The code is in the chat. ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      // A link reads as its words; a bare address as "a link"
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' a link ')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/gm, (_line, item: string) => (/[.!?:;]$/.test(item) ? item : `${item}.`))
      .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
      .replace(/^\s*>\s?/gm, '')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** The answer in sentence-sized pieces, the first one short so speech starts at once. */
// A dot inside a word or number ("3.5", "v1.2", "example.com") is not the end of a sentence
const INNER_DOT = '\u2024';
export const speechChunks = (text: string): string[] =>
  splitSentences(speakable(text).replace(/(?<=\w)\.(?=\w)/g, INNER_DOT)).map(chunk => chunk.replaceAll(INNER_DOT, '.'));

/** Whether an answer is read as it arrives: always, or only after he spoke. */
export const readsAloud = (mode: ReadAloud, spoken: boolean): boolean =>
  mode === 'always' || (mode === 'voice' && spoken);

export const readAloudOf = (value: unknown): ReadAloud =>
  value === 'off' || value === 'always' || value === 'voice' ? value : 'voice';
