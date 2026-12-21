/**
 * Scoring for the listening eval (#42): word error rate against what was really said, per recogniser, over a set of
 * recordings, and which one wins. Plain code with no model, so CI can check a measured table without audio.
 */

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** Word error rate of one reading: (substitutions + deletions + insertions) / words really said. */
export function wordErrorRate(said: string, heard: string): number {
  const a = words(said);
  const b = words(heard);
  if (!a.length) return b.length ? 1 : 0;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length] / a.length;
}

export interface Reading {
  engine: string;
  // What was really said, what the recogniser wrote, and how long it took
  said: string;
  heard: string;
  seconds: number;
  // Whether a radio or other talk played behind it
  noisy?: boolean;
}

export interface EngineScore {
  engine: string;
  // Over all words said, not an average of averages, so long recordings count for what they are
  wer: number;
  noisyWer: number | null;
  medianSeconds: number;
  readings: number;
}

export function scoreEngines(readings: Reading[]): EngineScore[] {
  const engines = [...new Set(readings.map(reading => reading.engine))];
  return engines
    .map(engine => {
      const mine = readings.filter(reading => reading.engine === engine);
      const rate = (list: Reading[]) => {
        const total = list.reduce((sum, r) => sum + words(r.said).length, 0);
        const wrong = list.reduce((sum, r) => sum + wordErrorRate(r.said, r.heard) * words(r.said).length, 0);
        return total ? wrong / total : 0;
      };
      const noisy = mine.filter(reading => reading.noisy);
      const times = mine.map(reading => reading.seconds).sort((x, y) => x - y);
      return {
        engine,
        wer: rate(mine),
        noisyWer: noisy.length ? rate(noisy) : null,
        medianSeconds: times.length ? times[Math.floor(times.length / 2)] : 0,
        readings: mine.length,
      };
    })
    .sort((x, y) => x.wer - y.wer || x.medianSeconds - y.medianSeconds);
}

/** The engine to make the default: the most accurate, the faster one on a tie (within half a point). */
export const bestEngine = (scores: EngineScore[]): string | null => {
  if (!scores.length) return null;
  const top = scores[0].wer;
  return [...scores].filter(score => score.wer - top < 0.005).sort((x, y) => x.medianSeconds - y.medianSeconds)[0]
    .engine;
};
