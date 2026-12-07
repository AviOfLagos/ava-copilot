import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

/**
 * His words written down by the Mac itself (docs/desktop-voice.md, V5): Apple's on-device SpeechTranscriber, through
 * the small `ava-listen` helper (native/ava-listen.swift) the app carries. Measured the most accurate and the fastest
 * recogniser the app could use (4.9 % word errors, 0.19 s a sentence with the helper's start), with nothing to
 * download and many languages. Where it cannot (macOS before 26, a language macOS lacks, the helper missing), Ava
 * Brain's own model writes the words down as before.
 */

// One utterance: a little over a second of work at most, model load included
const TIMEOUT_MS = 20_000;
// What macOS has does not change often: asked again after a while, so a language he adds is picked up
const READY_TTL_MS = 10 * 60_000;

export type Run = (file: string, args: string[], input: Buffer | null) => Promise<string>;

const run: Run = (file, args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout) =>
      // The helper says why in its JSON even when it exits non-zero
      error && !String(stdout).trim() ? reject(error) : resolve(String(stdout)),
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input ?? undefined);
  });

/** macOS's name for his language: "pt-BR" stays, "en" becomes "en-US". */
export const macLocale = (lang: string): string => {
  const [language, region] = lang.split(/[-_]/);
  if (!language || !/^[a-zA-Z]{2,3}$/.test(language)) return 'en-US';
  return region && /^[a-zA-Z0-9]{2,3}$/.test(region)
    ? `${language.toLowerCase()}-${region.toUpperCase()}`
    : language.toLowerCase();
};

function parse(output: string): Record<string, unknown> {
  try {
    const value = JSON.parse(output.trim().split('\n').pop() ?? '{}') as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export class MacListener {
  private readonly ready = new Map<string, { at: number; ok: Promise<boolean> }>();

  constructor(
    // The helper's path, or null where the app has none (a development run without it built)
    private readonly helper: string | null,
    private readonly exec: Run = run,
    private readonly now: () => number = Date.now,
  ) {}

  static at(path: string): MacListener {
    return new MacListener(existsSync(path) ? path : null);
  }

  /** Whether the Mac can write down his language now. Never throws. */
  canListen(lang: string): Promise<boolean> {
    if (!this.helper) return Promise.resolve(false);
    const locale = macLocale(lang);
    const known = this.ready.get(locale);
    if (known && this.now() - known.at < READY_TTL_MS) return known.ok;
    const ok = this.exec(this.helper, ['check', locale], null)
      .then(output => {
        const reply = parse(output);
        return reply.supported === true && reply.installed === true;
      })
      .catch(() => {
        // The helper failed to answer (slow first start, a crash): ask again next time rather than for 10 minutes
        this.ready.delete(locale);
        return false;
      });
    this.ready.set(locale, { at: this.now(), ok });
    return ok;
  }

  /** The words in 16 kHz mono samples. Throws when the Mac could not write them down. */
  async transcribe(samples: Float32Array, lang: string): Promise<string> {
    if (!this.helper) throw new Error('The Mac’s speech recognition is not in this build.');
    const audio = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    const reply = parse(await this.exec(this.helper, ['transcribe', macLocale(lang)], audio));
    if (typeof reply.text === 'string') return reply.text.slice(0, 10_000);
    // Asked again next time: the language may have gone, or the helper failed once
    this.ready.delete(macLocale(lang));
    throw new Error(typeof reply.error === 'string' ? reply.error.slice(0, 200) : 'The Mac could not write that down.');
  }
}
