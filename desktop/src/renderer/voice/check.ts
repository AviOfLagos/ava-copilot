/**
 * "Check voice" in Settings › Voice (docs/desktop-voice.md): the app's own "Check this computer". It needs no talking
 * and plays nothing aloud. Ava's voice renders a sentence, the local speech model writes that sound down, and the words
 * are compared; the microphone is opened once to see which one it is and that the echo canceller is on. Each line
 * says what was found and, when something is off, what to do.
 */

export const CHECK_SENTENCE = 'Ava can hear you and answer you on this Mac.';

export interface CheckLine {
  id: 'microphone' | 'voice' | 'listening';
  ok: boolean;
  text: string;
}

export interface CheckDeps {
  // Opens the microphone he chose (or the default) and lets go at once: its name and whether echo is cancelled
  microphone: () => Promise<{ label: string; echoCancellation: boolean }>;
  // Ava's voice: the sentence as sound, and how long it lasts in seconds
  speak: (text: string) => Promise<{ samples16k: Float32Array; seconds: number }>;
  // The local speech model: whether it is on this Mac, and the words it writes down
  listenInstalled: () => Promise<boolean>;
  transcribe: (samples: Float32Array) => Promise<string>;
  now: () => number;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** The share of the expected words that were written down, in order (longest common run of words). */
export function wordMatch(expected: string, heard: string): number {
  const a = words(expected);
  const b = words(heard);
  if (!a.length) return 0;
  const row = new Array(b.length + 1).fill(0);
  for (const word of a) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = word === b[j - 1] ? diagonal + 1 : Math.max(row[j], row[j - 1]);
      diagonal = above;
    }
  }
  return row[b.length] / a.length;
}

// A step that never answers (a microphone prompt left open, Ava Brain gone) fails, it does not hang the check
// Ava's voice gets longer: on a busy Mac, its first render after start-up can take a while
const STEP_MS = { microphone: 20_000, speak: 45_000, listen: 60_000 };
export function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not answer in ${Math.round(ms / 1000)} s.`)), ms);
    work.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const message = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

export async function checkVoice(deps: CheckDeps): Promise<CheckLine[]> {
  const lines: CheckLine[] = [];
  try {
    const mic = await within(deps.microphone(), STEP_MS.microphone, 'The microphone');
    lines.push(
      mic.echoCancellation
        ? { id: 'microphone', ok: true, text: `Microphone: ${mic.label || 'the Mac’s default'}, echo cancelling on.` }
        : {
            id: 'microphone',
            ok: false,
            text: `Microphone: ${mic.label || 'the Mac’s default'}, but echo cancelling is off. Use headphones, or pick another microphone.`,
          },
    );
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    lines.push({
      id: 'microphone',
      ok: false,
      text:
        name === 'NotAllowedError'
          ? 'Microphone: off for Ava. Turn it on in System Settings › Privacy & Security › Microphone.'
          : name === 'NotFoundError'
            ? 'Microphone: none found. Plug one in, or pick another one below.'
            : `Microphone: ${message(error, 'it did not open.')}`,
    });
  }

  let sound: { samples16k: Float32Array; seconds: number } | null = null;
  try {
    const started = deps.now();
    sound = await within(deps.speak(CHECK_SENTENCE), STEP_MS.speak, 'Ava’s voice');
    const took = deps.now() - started;
    const fast = took < sound.seconds * 1000;
    lines.push({
      id: 'voice',
      ok: fast,
      text: fast
        ? `Ava’s voice: ready in ${seconds(took)} for ${seconds(sound.seconds * 1000)} of speech.`
        : `Ava’s voice: slow, ${seconds(took)} for ${seconds(sound.seconds * 1000)} of speech. Pick a lighter Mac voice above.`,
    });
  } catch (error) {
    lines.push({ id: 'voice', ok: false, text: `Ava’s voice: ${message(error, 'the Mac voice did not speak.')}` });
  }

  if (!(await within(deps.listenInstalled(), STEP_MS.speak, 'Ava Brain').catch(() => false))) {
    lines.push({
      id: 'listening',
      ok: false,
      text: 'Writing down: the speech model is not on this Mac yet. Download it below.',
    });
    return lines;
  }
  if (!sound) {
    lines.push({
      id: 'listening',
      ok: false,
      text: 'Writing down: not checked, Ava’s voice gave nothing to write down.',
    });
    return lines;
  }
  try {
    const started = deps.now();
    const heard = await within(deps.transcribe(sound.samples16k), STEP_MS.listen, 'Ava Brain');
    const took = deps.now() - started;
    const match = wordMatch(CHECK_SENTENCE, heard);
    const good = match >= 0.7;
    lines.push({
      id: 'listening',
      ok: good,
      text: good
        ? `Writing down: ${Math.round(match * 100)}% of the words right, in ${seconds(took)}.`
        : `Writing down: only ${Math.round(match * 100)}% of the words right (“${heard.trim()}”). Check the language in Voice and language.`,
    });
  } catch (error) {
    lines.push({
      id: 'listening',
      ok: false,
      text: `Writing down: ${message(error, 'Ava Brain did not write it down.')}`,
    });
  }
  return lines;
}
