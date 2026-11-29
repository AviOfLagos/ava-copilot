import { useState } from 'react';
import { Row, Section } from '../ui';
import { Choice, RecordStatus, num, text, useSettingsRecord } from '../settings-common/record';
import { DEFAULT_LIVE_VOICE, DEFAULT_VOICE_LANGUAGE, LIVE_VOICES, VOICE_LANGUAGES } from './lists';

const READ_ALOUD = [
  { value: 'off', label: 'Off' },
  { value: 'voice', label: 'When I used voice' },
  { value: 'always', label: 'Always' },
] as const;
type ReadAloud = (typeof READ_ALOUD)[number]['value'];

/**
 * Settings › Voice, the parts that are settings: Voice and language, then Voice output. The engines, their models,
 * devices, the wake word and the health check are about the browser's computer and stay in the extension.
 */
export function VoiceSettings() {
  const general = useSettingsRecord('general-settings');
  const name =
    general.loaded.state === 'ok' && general.loaded.data ? text(general.loaded.data, 'assistantName', 'Ava') : 'Ava';
  const identity = useSettingsRecord('voice-identity');
  const tts = useSettingsRecord('tts-settings');
  return (
    <div className="settings-stack">
      <RecordStatus loaded={identity.loaded} note={identity.note}>
        {value => (
          <Section title="Voice and language">
            <Row
              label="Live voice"
              hint="The Gemini voice for spoken conversations. It stays the same every time; a personality's voice only changes read-aloud, and only if you set one.">
              <Choice
                label="Live voice"
                value={text(value, 'liveVoice', DEFAULT_LIVE_VOICE)}
                options={LIVE_VOICES.map(voice => ({ value: voice.name, label: `${voice.name} · ${voice.note}` }))}
                onChange={liveVoice => void identity.save({ liveVoice })}
              />
            </Row>
            <Row
              label="Language"
              hint={`${name} always speaks this, unless you ask her to switch for one conversation. Applies from the next conversation.`}>
              <Choice
                label="Language"
                value={text(value, 'language', DEFAULT_VOICE_LANGUAGE)}
                options={VOICE_LANGUAGES.map(language => ({ value: language.code, label: language.name }))}
                onChange={language => void identity.save({ language })}
              />
            </Row>
          </Section>
        )}
      </RecordStatus>
      <RecordStatus loaded={tts.loaded} note={tts.note}>
        {value => {
          return (
            <Section title="Voice output">
              <Row label="Read answers aloud">
                <Choice<ReadAloud>
                  label="Read answers aloud"
                  value={text(value, 'readAloud', 'voice') as ReadAloud}
                  options={READ_ALOUD}
                  onChange={readAloud => void tts.save({ readAloud })}
                />
              </Row>
              <RateRow rate={num(value, 'rate', 1)} onSave={rate => void tts.save({ rate })} />
            </Section>
          );
        }}
      </RecordStatus>
    </div>
  );
}

/** Saved when he lets go, not at every step of the slider. */
function RateRow({ rate, onSave }: { rate: number; onSave: (rate: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? rate;
  const commit = () => {
    if (draft !== null && draft !== rate) onSave(draft);
    setDraft(null);
  };
  return (
    <Row label="Speaking rate" hint={`${shown.toFixed(1)}×`}>
      <input
        type="range"
        aria-label="Speaking rate"
        min={0.5}
        max={2}
        step={0.1}
        value={shown}
        onChange={event => setDraft(Number(event.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
    </Row>
  );
}
