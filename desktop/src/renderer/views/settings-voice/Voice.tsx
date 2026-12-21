import { useEffect, useState } from 'react';
import { callView, Row, Section } from '../ui';
import { FLOOR_PREFS_EVENT, PAUSE_CHOICES, floorPauseMinutes, setFloorPauseMinutes } from '../../voice/floor-prefs';
import { Choice, RecordStatus, num, text, useSettingsRecord } from '../settings-common/record';
import { DEFAULT_LIVE_VOICE, DEFAULT_VOICE_LANGUAGE, LIVE_VOICES, VOICE_LANGUAGES } from './lists';
import { voiceFor, voicesFor } from '../../voice/speaker';
import { VOICE_STOP_EVENT, chooseMacVoice, chosenMacVoice, useMacVoices } from '../../voice/useVoiceOut';
import { megabytes, MODEL_NAMES, useListenModels, useMacListening } from '../../voice/useVoiceIn';
import { engineVoiceFor, isNatural, naturalChoices } from '../../voice/natural';
import { chooseDevice, chosenDevice, useAudioDevices } from '../../voice/devices';
import type { AudioDevice, DeviceKind } from '../../voice/devices';
import { WebAudioOut } from '../../voice/player';
import { checkVoice } from '../../voice/check';
import { TALK_ENGINE_KEY, talkEngine } from '../../voice/useTalk';
import type { TalkEngine } from '../../voice/useTalk';
import type { CheckLine } from '../../voice/check';
import { openMic } from '../../voice/devices';
import { DESKTOP_VOICE_ROUTES, LISTEN_MODEL_IDS, desktopVoiceModelsReplySchema, listenModelFor } from '@protocol';

const READ_ALOUD = [
  { value: 'off', label: 'Off' },
  { value: 'voice', label: 'When I used voice' },
  { value: 'always', label: 'Always' },
] as const;
type ReadAloud = (typeof READ_ALOUD)[number]['value'];

/**
 * Settings › Voice, the parts that are settings: Voice and language, then Voice output. The engines, their models,
 * the wake word, the voice presets and the vocabulary are about the browser's computer and stay in the extension.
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
      <HandsFreeSection
        lang={
          identity.loaded.state === 'ok' && identity.loaded.data
            ? text(identity.loaded.data, 'language', DEFAULT_VOICE_LANGUAGE)
            : DEFAULT_VOICE_LANGUAGE
        }
      />
      <ListeningSection
        lang={
          identity.loaded.state === 'ok' && identity.loaded.data
            ? text(identity.loaded.data, 'language', DEFAULT_VOICE_LANGUAGE)
            : DEFAULT_VOICE_LANGUAGE
        }
      />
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
              <NaturalVoiceRow />
              <MacVoiceRow
                lang={
                  identity.loaded.state === 'ok' && identity.loaded.data
                    ? text(identity.loaded.data, 'language', DEFAULT_VOICE_LANGUAGE)
                    : DEFAULT_VOICE_LANGUAGE
                }
                rate={num(value, 'rate', 1)}
              />
              <DevicesRows />
            </Section>
          );
        }}
      </RecordStatus>
    </div>
  );
}

const PATIENCE = [
  { value: 'quick', label: 'Quick' },
  { value: 'normal', label: 'Normal' },
  { value: 'patient', label: 'Let me think' },
] as const;
type Patience = (typeof PATIENCE)[number]['value'];

/** How long another agent waits after one has spoken (#45): one voice at a time, the next waits for him or this pause. */
function FloorPauseRow() {
  const [minutes, setMinutes] = useState(() => String(floorPauseMinutes()));
  useEffect(() => {
    const read = () => setMinutes(String(floorPauseMinutes()));
    window.addEventListener(FLOOR_PREFS_EVENT, read);
    return () => window.removeEventListener(FLOOR_PREFS_EVENT, read);
  }, []);
  return (
    <Row
      label="Wait before another agent speaks"
      hint="Only one voice speaks at a time. After one agent has spoken, the next waits until you reply, or this long.">
      <Choice<string>
        label="Wait before another agent speaks"
        value={minutes}
        options={PAUSE_CHOICES}
        onChange={value => setFloorPauseMinutes(Number(value))}
      />
    </Row>
  );
}

/**
 * Talking with Ava hands-free (docs/desktop-voice.md, V3): how long a pause ends his turn (the same setting as the
 * extension's live voice), and "Check voice", which tests the whole loop on this Mac without his voice.
 */
function HandsFreeSection({ lang }: { lang: string }) {
  const meeting = useSettingsRecord('meeting-settings');
  // The check speaks as the chat does: his Mac voice (or the language's), his rate
  const voices = useMacVoices();
  const tts = useSettingsRecord('tts-settings');
  const rate = tts.loaded.state === 'ok' && tts.loaded.data ? num(tts.loaded.data, 'rate', 1) : 1;
  const [lines, setLines] = useState<CheckLine[] | null>(null);
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    setLines(null);
    try {
      const chosen = chosenMacVoice();
      const voice = voiceFor(voices, isNatural(chosen) ? null : chosen, lang);
      setLines(await checkVoice(voiceCheckDeps(lang, engineVoiceFor(chosen, voice), rate)));
    } finally {
      setChecking(false);
    }
  };
  return (
    <Section title="Hands-free" hint="Talking with Ava: she answers aloud and listens again.">
      <RecordStatus loaded={meeting.loaded} note={meeting.note}>
        {value => (
          <Row
            label="How long Ava waits for you to finish"
            hint="How long a pause may be before Ava takes it as the end of what you said. “Let me think” suits slow, thoughtful speech. The extension’s live voice uses the same setting.">
            <Choice<Patience>
              label="How long Ava waits for you to finish"
              value={text(value, 'turnPatience', 'normal') as Patience}
              options={PATIENCE}
              onChange={turnPatience => void meeting.save({ turnPatience })}
            />
          </Row>
        )}
      </RecordStatus>
      <TalkEngineRow />
      <SmartPausesRow />
      <FloorPauseRow />
      <Row
        label="Check voice"
        hint="Tests the microphone, Ava’s voice and writing down on this Mac. You don’t need to talk, and nothing is played aloud.">
        <button type="button" className="ghost" disabled={checking} onClick={() => void check()}>
          {checking ? 'Checking…' : 'Check voice'}
        </button>
      </Row>
      {lines ? (
        <ul className="voice-check" aria-label="Voice check">
          {lines.map(line => (
            <li key={line.id} className={line.ok ? 'note' : 'note note-error'}>
              {line.ok ? '✓ ' : '! '}
              {line.text}
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

/** The real microphone, Mac voice and speech model for "Check voice". */
function voiceCheckDeps(lang: string, voice: string, rate: number) {
  return {
    microphone: async () => {
      const stream = await openMic();
      const track = stream.getAudioTracks()[0];
      const result = { label: track?.label ?? '', echoCancellation: track?.getSettings().echoCancellation === true };
      stream.getTracks().forEach(item => item.stop());
      return result;
    },
    speak: async (words: string) => {
      const reply = await window.ava.speak(words, voice, lang, rate);
      if (!reply.ok) throw new Error(reply.message);
      // Decoded at the speech model's rate: the context resamples it
      const context = new AudioContext({ sampleRate: 16_000 });
      try {
        const buffer = await context.decodeAudioData(reply.audio.slice().buffer);
        return { samples16k: new Float32Array(buffer.getChannelData(0)), seconds: buffer.duration };
      } finally {
        void context.close();
      }
    },
    listenInstalled: async () => {
      if (await window.ava.listenReady(lang).catch(() => false)) return true;
      const reply = await callView(DESKTOP_VOICE_ROUTES.models, {}, desktopVoiceModelsReplySchema);
      return reply.models.some(model => model.id === listenModelFor(lang) && model.installed);
    },
    transcribe: async (samples: Float32Array) => {
      const reply = await window.ava.transcribe(listenModelFor(lang), lang, samples);
      if (!reply.ok) throw new Error(reply.message);
      return reply.text;
    },
    now: () => performance.now(),
  };
}

/**
 * Voice input in the app (docs/desktop-voice.md, V2): the speech models that write down what he says on this Mac.
 * Fetched only on his click on a button that shows the size; removing one frees the space.
 */
function ListeningSection({ lang }: { lang: string }) {
  const listen = useListenModels(true);
  const mac = useMacListening(lang);
  return (
    <Section
      title="Voice input"
      hint="The Talk button in the chat writes down what you say on this Mac. Your voice never leaves it.">
      <Row
        label="The Mac’s own speech recognition"
        hint={
          mac === null
            ? 'Asking the Mac…'
            : mac
              ? 'In use: the most accurate and fastest here, with nothing to download. The models below are only needed if it stops working.'
              : 'Not available for this language on this Mac (it needs macOS 26). A model below writes your words down instead.'
        }
      />
      {listen.error ? <p className="note note-error">{listen.error}</p> : null}
      {(listen.models ?? [])
        .flatMap(model => (isListenModel(model.id) ? [model] : []))
        .map(model => (
          <Row
            key={model.id}
            label={MODEL_NAMES[model.id]}
            hint={
              model.downloading
                ? `Downloading: ${megabytes(model.downloading.done)} of ${megabytes(model.downloading.total)}…`
                : (model.error ??
                  (model.installed
                    ? `On this Mac (${megabytes(model.bytes)}).`
                    : `Not downloaded. ${megabytes(model.bytes)} from Hugging Face, once.`))
            }>
            {model.downloading ? null : model.installed ? (
              <button type="button" className="ghost" onClick={() => void listen.remove(model.id)}>
                Remove
              </button>
            ) : (
              <button type="button" className="ghost" onClick={() => void listen.download(model.id)}>
                Download {megabytes(model.bytes)}
              </button>
            )}
          </Row>
        ))}
    </Section>
  );
}

/**
 * Smart pauses (docs/desktop-voice.md, V6, #35): a small model that hears from his voice whether he finished, so Ava
 * answers a finished sentence sooner and waits when he stops mid-thought. Fetched only on his click.
 */
/** Which voice Hands-free talks with (V7): Gemini Live, or the voices on this Mac. */
function TalkEngineRow() {
  const [engine, setEngine] = useState<TalkEngine>(talkEngine);
  return (
    <Row
      label="Hands-free voice"
      hint={
        engine === 'live'
          ? 'Gemini Live: Ava hears you and answers in a natural voice in real time, and you can talk over her. Uses your Gemini key from Settings › Models, so your voice goes to Google while you talk. Without it, or offline, Ava uses the voice on this Mac.'
          : 'The voices on this Mac: free and offline. Your words are written down on this Mac and Ava reads her answer aloud.'
      }>
      <Choice<TalkEngine>
        label="Hands-free voice"
        value={engine}
        options={[
          { value: 'live', label: 'Gemini Live (natural, cloud)' },
          { value: 'mac', label: 'On this Mac (free, offline)' },
        ]}
        onChange={next => {
          localStorage.setItem(TALK_ENGINE_KEY, next);
          setEngine(next);
        }}
      />
    </Row>
  );
}

function SmartPausesRow() {
  const models = useListenModels(true);
  const model = models.models?.find(item => item.id === 'smart-turn') ?? null;
  if (!model) return null;
  return (
    <Row
      label="Smart pauses"
      hint={
        model.downloading
          ? `Downloading: ${megabytes(model.downloading.done)} of ${megabytes(model.downloading.total)}…`
          : (model.error ??
            (model.installed
              ? 'On. Ava hears when you have finished, answers sooner, and waits when you stop mid-thought.'
              : `Ava hears from your voice whether you have finished, so she answers sooner and does not cut in when you pause to think. ${megabytes(model.bytes)} from Hugging Face, once.`))
      }>
      {model.downloading ? null : model.installed ? (
        <button type="button" className="ghost" onClick={() => void models.remove('smart-turn')}>
          Remove
        </button>
      ) : (
        <button type="button" onClick={() => void models.download('smart-turn')}>
          Download {megabytes(model.bytes)}
        </button>
      )}
    </Row>
  );
}

const isListenModel = (id: string): id is (typeof LISTEN_MODEL_IDS)[number] =>
  (LISTEN_MODEL_IDS as readonly string[]).includes(id);

/**
 * Ava's natural voice (docs/desktop-voice.md, V4): Kokoro, made on this Mac by Ava Brain. Fetched only on his click on
 * a button that shows the size; until then she reads with the Mac's best voice.
 */
function NaturalVoiceRow() {
  const models = useListenModels(true);
  const model = models.models?.find(item => item.id === 'kokoro') ?? null;
  if (models.error) return <p className="note note-error">{models.error}</p>;
  if (!model) return null;
  return (
    <Row
      label="Natural voice"
      hint={
        model.downloading
          ? `Downloading: ${megabytes(model.downloading.done)} of ${megabytes(model.downloading.total)}…`
          : (model.error ??
            (model.installed
              ? `On this Mac (${megabytes(model.bytes)}). Made here, offline and free; nothing is sent anywhere.`
              : `A voice that sounds like a person, made on this Mac. Until it is downloaded, Ava uses the Mac’s best voice. ${megabytes(model.bytes)} from Hugging Face, once.`))
      }>
      {model.downloading ? null : model.installed ? (
        <button type="button" className="ghost" onClick={() => void models.remove('kokoro')}>
          Remove
        </button>
      ) : (
        <button type="button" onClick={() => void models.download('kokoro')}>
          Download {megabytes(model.bytes)}
        </button>
      )}
    </Row>
  );
}

/**
 * The voice the app speaks with on this Mac (docs/desktop-voice.md, V1 and V4): Ava's natural voice by default, or one
 * of the Mac's own. Kept in the window, not shared with Chrome, which has its own voices.
 */
function MacVoiceRow({ lang, rate }: { lang: string; rate: number }) {
  const voices = voicesFor(useMacVoices(), lang);
  const [chosen, setChosen] = useState(chosenMacVoice() ?? '');
  const hear = () => {
    const voice = isNatural(chosen) ? null : (voices.find(item => item.voiceURI === chosen) ?? null);
    const words = 'Hello, this is how I sound on this Mac.';
    window.dispatchEvent(new Event(VOICE_STOP_EVENT));
    // As the chat plays her: rendered to sound, on the speaker he chose
    void sample(words, engineVoiceFor(chosen || null, voice), voice?.lang ?? lang, rate).catch(() => {
      const utterance = new SpeechSynthesisUtterance(words);
      utterance.rate = rate;
      utterance.lang = voice?.lang ?? lang;
      if (voice) utterance.voice = voice;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    });
  };
  return (
    <Row
      label="Voice in this app"
      hint="Ava’s natural voice is made on this Mac. The Mac’s own voices are offline too; add better ones in System Settings › Accessibility › Spoken Content › System voice › Manage voices.">
      <select
        aria-label="Voice in this app"
        value={chosen}
        onChange={event => {
          setChosen(event.target.value);
          chooseMacVoice(event.target.value || null);
        }}>
        <option value="">Natural · Heart (default)</option>
        <optgroup label="Natural, made on this Mac">
          {naturalChoices.map(choice => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </optgroup>
        <optgroup label="The Mac’s own voices">
          {voices.map(voice => (
            <option key={voice.voiceURI} value={voice.voiceURI}>
              {`${voice.name} · ${voice.lang}`}
            </option>
          ))}
        </optgroup>
      </select>
      <button type="button" className="ghost" onClick={hear}>
        Hear it
      </button>
    </Row>
  );
}

// One player for the samples in Settings, so a second "Hear it" replaces the first
let samplePlayer: WebAudioOut | null = null;
async function sample(words: string, voice: string | null, lang: string, rate: number): Promise<void> {
  const reply = await window.ava.speak(words, voice, lang, rate);
  if (!reply.ok) throw new Error(reply.message);
  if (!samplePlayer) {
    const player = new WebAudioOut();
    window.addEventListener(VOICE_STOP_EVENT, () => player.stop());
    samplePlayer = player;
  }
  samplePlayer.play(await samplePlayer.decode(reply.audio), () => undefined);
}

/**
 * The microphone and speaker for voice in the app (docs/desktop-voice.md): the Mac's default unless he picks one, and
 * the default again whenever the one he picked is unplugged.
 */
function DevicesRows() {
  const { inputs, outputs } = useAudioDevices();
  return (
    <>
      <DeviceRow
        kind="audioinput"
        label="Microphone"
        hint="What Talk and Hands-free listen with. Headphones with a mic keep Ava’s voice out of what you say."
        devices={inputs}
      />
      <DeviceRow
        kind="audiooutput"
        label="Speaker"
        hint="Where Ava’s voice plays. Hear it above plays here too."
        devices={outputs}
      />
    </>
  );
}

function DeviceRow(props: { kind: DeviceKind; label: string; hint: string; devices: AudioDevice[] }) {
  const [chosen, setChosen] = useState(chosenDevice(props.kind) ?? '');
  const listed = props.devices.some(device => device.id === chosen);
  const gone = chosen !== '' && props.devices.length > 0 && !listed;
  // The names are hidden until the microphone was allowed: his choice still holds, shown as such
  const unknown = chosen !== '' && props.devices.length === 0;
  return (
    <Row
      label={props.label}
      hint={gone ? 'The one you chose is not connected: the Mac’s default is used until it is.' : props.hint}>
      <select
        aria-label={props.label}
        value={gone ? '' : chosen}
        onChange={event => {
          setChosen(event.target.value);
          chooseDevice(props.kind, event.target.value || null);
        }}>
        <option value="">The Mac’s default</option>
        {unknown ? <option value={chosen}>The one you chose</option> : null}
        {props.devices.map(device => (
          <option key={device.id} value={device.id}>
            {device.label}
          </option>
        ))}
      </select>
    </Row>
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
