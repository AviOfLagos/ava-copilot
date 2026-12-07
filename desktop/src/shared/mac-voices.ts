/**
 * Which of the Mac's own voices is a good default (docs/desktop-voice.md, V4), shared by the main process (`say`) and
 * the window (the system voice it falls back to). Pure, so it is tested without a Mac.
 */

// The Mac's joke voices ("Albert", "Bubbles", "Zarvox"…): never a default. "Albert" is the first en_US voice in
// `say -v ?`, so before this list it was the voice Ava answered in when none was chosen
const NOVELTY = new Set([
  'Albert',
  'Bad News',
  'Bahh',
  'Bells',
  'Boing',
  'Bubbles',
  'Cellos',
  'Fred',
  'Good News',
  'Jester',
  'Junior',
  'Kathy',
  'Organ',
  'Ralph',
  'Superstar',
  'Trinoids',
  'Whisper',
  'Wobble',
  'Zarvox',
]);
// The older synthetic voices that came with Siri's era: clear but flat
const FLAT = new Set(['Eddy', 'Flo', 'Grandma', 'Grandpa', 'Reed', 'Rocko', 'Sandy', 'Shelley']);
// The best of the voices every Mac has (British first: closest to Nigerian and other Commonwealth English)
const GOOD = ['Daniel', 'Samantha', 'Karen', 'Moira', 'Tessa', 'Rishi'];

export const baseName = (name: string) => name.replace(/\s*\(.*\)\s*$/, '');

/** Lower is better: voices he added (Premium, Enhanced) first, then the good built-in ones, joke voices last. */
export function voiceRank(name: string): number {
  if (/\(Premium\)/i.test(name)) return 0;
  if (/\(Enhanced\)/i.test(name)) return 1;
  const base = baseName(name);
  if (GOOD.includes(base)) return 2 + GOOD.indexOf(base) / 10;
  if (NOVELTY.has(base)) return 9;
  if (FLAT.has(base)) return 5;
  return 4;
}
