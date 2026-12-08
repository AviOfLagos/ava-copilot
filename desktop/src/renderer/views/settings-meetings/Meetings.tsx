import { Row, Section, Toggle } from '../ui';
import { NumberField, RecordStatus, bool, num, useSettingsRecord } from '../settings-common/record';
import type { Value } from '../settings-common/record';
import { clock, fromClock, minutesOf, timeOrNull } from './time';

/** A time of day, saved as soon as a whole one is picked. */
function TimeField({ label, value, onSave }: { label: string; value: string | null; onSave: (value: string) => void }) {
  return (
    <input
      className="settings-time"
      type="time"
      aria-label={label}
      value={value ?? ''}
      onChange={event => {
        if (fromClock(event.target.value)) onSave(event.target.value);
      }}
    />
  );
}

/**
 * Settings › Meetings, the same records as the extension's Settings › Meetings: notes, the morning brief, the Inbox's
 * spoken announcements and quiet hours, and screen recordings. Taking notes and recording happen in the browser; these
 * are only how it does them. Reading open tabs (the Inbox's watchers) stays in the browser: it is about tabs.
 */
export function MeetingsSettings() {
  return (
    <div className="settings-stack">
      <Notes />
      <Brief />
      <Inbox />
      <Recordings />
    </div>
  );
}

function Notes() {
  const { loaded, save, note } = useSettingsRecord('meeting-settings');
  const toggle = (value: Value, key: string, label: string, hint: string) => (
    <Row label={label} hint={hint}>
      <Toggle label={label} checked={bool(value, key)} onChange={checked => void save({ [key]: checked })} />
    </Row>
  );
  return (
    <RecordStatus loaded={loaded} note={note}>
      {value => (
        <Section title="Meetings">
          {toggle(
            value,
            'autoNotes',
            'Take notes when I join a call',
            'On Meet, Zoom and Teams, from the call’s captions. Alt+Shift+M adds its audio.',
          )}
          {toggle(value, 'includeMic', 'Include my microphone', 'Mix your own voice into the recording.')}
          <Row
            label="Live captions"
            hint={
              bool(value, 'liveCaptions')
                ? 'Instant captions from Gemini Live while recording, about $0.30 an hour. The full transcript is made either way.'
                : 'Off. They send audio to Gemini and cost about $0.30 an hour, so they are turned on in Ava’s Settings in your browser.'
            }>
            <Toggle
              label="Live captions"
              checked={bool(value, 'liveCaptions')}
              // Turning them on sends audio out and spends: that is his click in your browser
              disabled={!bool(value, 'liveCaptions')}
              onChange={() => void save({ liveCaptions: false })}
            />
          </Row>
          <Row
            label="Refresh the summary every (minutes)"
            hint="How often the “So far” summary updates while recording.">
            <NumberField
              label="Refresh the summary every (minutes)"
              value={minutesOf(value.summaryEverySeconds, 2.5)}
              min={0.5}
              step={0.5}
              onSave={minutes => void save({ summaryEverySeconds: Math.round(minutes * 60) })}
            />
          </Row>
          {toggle(
            value,
            'keepAudio',
            'Keep the audio',
            'Off: audio is deleted once it is transcribed. On: it stays with the meeting.',
          )}
        </Section>
      )}
    </RecordStatus>
  );
}

function Brief() {
  const { loaded, save, note } = useSettingsRecord('brief-settings');
  return (
    <RecordStatus loaded={loaded} note={note}>
      {value => (
        <Section
          title="Morning brief"
          hint="Today’s calendar, what waits on you, open actions by workspace, and three priorities. One small model call a day.">
          <Row label="A brief every morning">
            <Toggle
              label="A brief every morning"
              checked={bool(value, 'enabled')}
              onChange={enabled => void save({ enabled })}
            />
          </Row>
          <Row label="Time">
            <TimeField
              label="Time"
              value={clock(value.hour, value.minute)}
              onSave={time => {
                const read = fromClock(time);
                if (read) void save(read);
              }}
            />
          </Row>
        </Section>
      )}
    </RecordStatus>
  );
}

function Inbox() {
  const { loaded, save, note } = useSettingsRecord('inbox-settings');
  return (
    <RecordStatus loaded={loaded} note={note}>
      {value => {
        const start = timeOrNull(value.quietHoursStart);
        const end = timeOrNull(value.quietHoursEnd);
        return (
          <Section title="Inbox">
            <Row
              label="Speak up when something needs me"
              hint="A short spoken line for a high-priority item, an approval, or a meeting about to start.">
              <Toggle
                label="Speak up when something needs me"
                checked={bool(value, 'speakUp')}
                onChange={speakUp => void save({ speakUp })}
              />
            </Row>
            <Row label="Quiet hours" hint="No spoken announcements during this time.">
              <span className="settings-times">
                From
                <TimeField
                  label="Quiet hours from"
                  value={start}
                  onSave={time => void save({ quietHoursStart: time })}
                />
                To
                <TimeField label="Quiet hours to" value={end} onSave={time => void save({ quietHoursEnd: time })} />
                {start || end ? (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void save({ quietHoursStart: null, quietHoursEnd: null })}>
                    Turn off
                  </button>
                ) : null}
              </span>
            </Row>
          </Section>
        );
      }}
    </RecordStatus>
  );
}

function Recordings() {
  const { loaded, save, note } = useSettingsRecord('recording-settings');
  return (
    <RecordStatus loaded={loaded} note={note}>
      {value => (
        <Section title="Screen recordings">
          <Row
            label="Stop a screen recording after (minutes)"
            hint="It also stops after two minutes of silence and when the call ends.">
            <NumberField
              label="Stop a screen recording after (minutes)"
              value={num(value, 'maxMinutes', 10)}
              min={1}
              max={60}
              step={1}
              onSave={maxMinutes => void save({ maxMinutes: Math.round(maxMinutes) })}
            />
          </Row>
        </Section>
      )}
    </RecordStatus>
  );
}

/** Settings › Rounds and check-ins: whether Ava does her rounds. What ran today and Run now stay in the browser. */
export function RoundsSettings() {
  const { loaded, save, note } = useSettingsRecord('rounds');
  return (
    <div className="settings-stack">
      <RecordStatus loaded={loaded} note={note}>
        {value => (
          <Section title="Rounds and check-ins">
            <Row
              label="Ava does her rounds"
              hint="A few times a day Ava reads your products’ numbers, your mail and what is stuck, and leaves one short digest each in the Inbox. Nothing is sent, posted or changed.">
              <Toggle
                label="Ava does her rounds"
                // A browser that never turned them off has them on
                checked={value.enabled !== false}
                onChange={enabled => void save({ enabled })}
              />
            </Row>
          </Section>
        )}
      </RecordStatus>
    </div>
  );
}
