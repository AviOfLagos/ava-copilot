import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { voiceRank } from '../shared/mac-voices';

export { voiceRank };

/**
 * Ava's voice as sound the window plays itself (docs/desktop-voice.md, "Her voice is never his").
 *
 * `speechSynthesis` in the window hands the words to macOS, which plays them outside Chromium. Chromium's echo
 * canceller only removes sound Chromium itself played, so her voice from the speakers reached the microphone whole and
 * was written down as his. Here the same Mac voices are rendered to a WAV file by `/usr/bin/say` (free, offline, the
 * voices he already has), and the window plays it through Web Audio, which the echo canceller hears and takes out.
 */

export const SPEAK_TEXT_MAX = 2000;
const SAY = '/usr/bin/say';
// A sentence renders in well under a second; a stuck voice is not waited on for ever
const RENDER_TIMEOUT_MS = 20_000;
// `say` reads its rate in words a minute; speechSynthesis's rate 1 is about this
const WORDS_PER_MINUTE = 185;

export interface MacVoice {
  name: string;
  // e.g. en_GB
  locale: string;
}

/** `say -v ?` lines: "Daniel              en_GB    # Hello! My name is Daniel." (names may hold spaces and brackets). */
export function parseVoices(listing: string): MacVoice[] {
  const voices: MacVoice[] = [];
  for (const line of listing.split('\n')) {
    const match = /^(.+?)\s+([a-z]{2,3}_[A-Z0-9]{2,3})\s+#/.exec(line);
    if (match) voices.push({ name: match[1].trim(), locale: match[2] });
  }
  return voices;
}

/**
 * The `say` voice for what the window asked: the voice he chose when `say` has it by that name, else the best voice
 * for his language (exact region first), else none (the Mac's default).
 */
export function pickVoice(voices: readonly MacVoice[], chosen: string | null, lang: string): string | null {
  if (chosen) {
    const exact = voices.find(voice => voice.name === chosen);
    if (exact) return exact.name;
  }
  const want = lang.replace('-', '_').toLowerCase();
  const base = want.split('_')[0];
  const best = (list: MacVoice[]) => [...list].sort((a, b) => voiceRank(a.name) - voiceRank(b.name))[0]?.name;
  return (
    best(voices.filter(voice => voice.locale.toLowerCase() === want && voiceRank(voice.name) < 9)) ??
    best(voices.filter(voice => voice.locale.toLowerCase().split('_')[0] === base)) ??
    null
  );
}

/** The words as `say` should read them: its embedded commands ([[rate 50]], [[inpt PHON]]) are not his to give. */
export const sayText = (text: string): string =>
  text
    .replace(/\[\[|\]\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SPEAK_TEXT_MAX);

export const sayRate = (rate: number): number =>
  Math.round(WORDS_PER_MINUTE * Math.min(2, Math.max(0.5, Number.isFinite(rate) ? rate : 1)));

type Run = (file: string, args: string[], input: string | null) => Promise<string>;

const run: Run = (file, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout: RENDER_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout)),
    );
    // say may exit before reading (a voice gone, the timeout): its closed stdin is not a crash of the app
    child.stdin?.on('error', () => undefined);
    if (input !== null) child.stdin?.end(input);
  });

export class MacSpeech {
  private voices: Promise<MacVoice[]> | null = null;

  constructor(private readonly exec: Run = run) {}

  private list(): Promise<MacVoice[]> {
    this.voices ??= this.exec(SAY, ['-v', '?'], null)
      .then(parseVoices)
      .catch(() => {
        this.voices = null;
        return [];
      });
    return this.voices;
  }

  /** Loads the voice list and the speech engine once, so her first answer is not the slow one. Never throws. */
  async warm(): Promise<void> {
    await this.render('Hello.', null, 'en-US', 1).catch(() => undefined);
  }

  /** One sentence of Ava's voice, as a WAV file (16-bit, 22.05 kHz, mono). */
  async render(text: string, chosen: string | null, lang: string, rate: number): Promise<Uint8Array> {
    const words = sayText(text);
    if (!words) throw new Error('Nothing to say.');
    const voice = pickVoice(await this.list(), chosen, lang);
    const folder = await mkdtemp(join(tmpdir(), 'ava-say-'));
    const out = join(folder, 'speech.wav');
    try {
      const args = ['-r', String(sayRate(rate)), '-o', out, '--file-format=WAVE', '--data-format=LEI16@22050'];
      if (voice) args.unshift('-v', voice);
      // The words go in on stdin (-f -), never as an argument
      await this.exec(SAY, [...args, '-f', '-'], words);
      return new Uint8Array(await readFile(out));
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
}
