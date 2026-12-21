import type { VoiceModelId } from './voiceEngineSettings';

/**
 * How each local recogniser measured (docs/desktop-voice.md, "Choosing by measurement"): word error rate over ten
 * assistant-style sentences, each clean and with a radio of other speech about 12 dB under, and the median time for a
 * four-second sentence, on an Apple M3. Synthetic voices only: a run on Avi's own recordings is still due (#42).
 *
 * A recogniser with no row here was never measured, so it is never the default. Moonshine tiny is one: it stays a
 * choice for a small download or a low battery, not what an untouched install uses.
 */
export interface MeasuredStt {
  // Share of words wrong, 0 to 1; lower is better
  wer: number;
  // Median seconds to write down a four-second sentence
  seconds: number;
}

export const MEASURED_STT: Partial<Record<VoiceModelId, MeasuredStt>> = {
  'moonshine-base': { wer: 0.056, seconds: 0.15 },
  'whisper-base': { wer: 0.057, seconds: 0.6 },
};

/** The most accurate measured recogniser; a tie goes to the faster one. */
export function bestMeasuredStt(measured: Partial<Record<VoiceModelId, MeasuredStt>> = MEASURED_STT): VoiceModelId {
  const rows = Object.entries(measured) as [VoiceModelId, MeasuredStt][];
  rows.sort(([, a], [, b]) => a.wer - b.wer || a.seconds - b.seconds);
  return rows[0][0];
}
