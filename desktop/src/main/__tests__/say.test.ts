import { readFile, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { MacSpeech, parseVoices, pickVoice, sayRate, sayText } from '../say';

const LISTING = [
  'Albert              en_US    # Hello! My name is Albert.',
  'Daniel              en_GB    # Hello! My name is Daniel.',
  'Eddy (English (UK)) en_GB    # Hello! My name is Eddy.',
  'Thomas              fr_FR    # Bonjour, je m’appelle Thomas.',
].join('\n');

describe('the Mac voice as sound', () => {
  it('reads the voice list, names with spaces and brackets included', () => {
    expect(parseVoices(LISTING)).toEqual([
      { name: 'Albert', locale: 'en_US' },
      { name: 'Daniel', locale: 'en_GB' },
      { name: 'Eddy (English (UK))', locale: 'en_GB' },
      { name: 'Thomas', locale: 'fr_FR' },
    ]);
  });

  it('uses his chosen voice when there is one, else his language, else the Mac default', () => {
    const voices = parseVoices(LISTING);
    expect(pickVoice(voices, 'Eddy (English (UK))', 'en-GB')).toBe('Eddy (English (UK))');
    expect(pickVoice(voices, 'Gone', 'en-GB')).toBe('Daniel');
    expect(pickVoice(voices, null, 'fr-CA')).toBe('Thomas');
    expect(pickVoice(voices, null, 'yo-NG')).toBeNull();
  });

  it('keeps say’s own commands out of his text and holds the rate in range', () => {
    expect(sayText('Hello [[rate 20]] there [[inpt PHON]]')).toBe('Hello rate 20 there inpt PHON');
    expect(sayRate(1)).toBe(185);
    expect(sayRate(5)).toBe(370);
    expect(sayRate(Number.NaN)).toBe(185);
  });

  it('renders through say with the words on stdin, never as an argument, and leaves no file behind', async () => {
    const calls: { args: string[]; input: string | null }[] = [];
    let out = '';
    const speech = new MacSpeech(async (_file, args, input) => {
      calls.push({ args, input });
      if (args[1] === '?') return LISTING;
      out = args[args.indexOf('-o') + 1];
      await writeFile(out, 'RIFF');
      return '';
    });
    const audio = await speech.render('Hi -v there', 'Daniel', 'en-GB', 1);
    expect(new TextDecoder().decode(audio)).toBe('RIFF');
    const run = calls[1];
    expect(run.args.slice(0, 2)).toEqual(['-v', 'Daniel']);
    expect(run.args.slice(-2)).toEqual(['-f', '-']);
    expect(run.input).toBe('Hi -v there');
    await expect(readFile(out)).rejects.toThrow();
  });

  it('warms up once and never throws, even when say fails', async () => {
    const calls: string[][] = [];
    const speech = new MacSpeech(async (_file, args) => {
      calls.push(args);
      throw new Error('say is gone');
    });
    await expect(speech.warm()).resolves.toBeUndefined();
    expect(calls.length).toBeGreaterThan(0);
  });
});
