import { describe, expect, it } from 'vitest';
import { DEFAULT_VOICE_ENGINE_SETTINGS, sttModelId } from '../voiceEngineSettings';
import { MEASURED_STT, bestMeasuredStt } from '../voiceMeasured';

describe('the default recogniser is the best measured one (#42)', () => {
  it('uses the most accurate measured model, so a worse default fails here', () => {
    const { stt, moonshineSize } = DEFAULT_VOICE_ENGINE_SETTINGS;
    expect(stt).not.toBe('gemini');
    const model = sttModelId(stt as 'moonshine' | 'whisper' | 'vosk', moonshineSize);
    expect(MEASURED_STT[model], `${model} was never measured`).toBeDefined();
    expect(model).toBe(bestMeasuredStt());
  });

  it('never defaults to Moonshine tiny, which has no measurement', () => {
    expect(DEFAULT_VOICE_ENGINE_SETTINGS.moonshineSize).not.toBe('tiny');
    expect(MEASURED_STT['moonshine-tiny']).toBeUndefined();
  });

  it('breaks an accuracy tie by speed', () => {
    expect(
      bestMeasuredStt({ 'moonshine-base': { wer: 0.05, seconds: 0.4 }, 'whisper-base': { wer: 0.05, seconds: 0.2 } }),
    ).toBe('whisper-base');
  });
});
