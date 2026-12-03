import { Row, Section, Toggle } from '../ui';
import { RecordStatus, bool, useSettingsRecord } from '../settings-common/record';
import type { Value } from '../settings-common/record';
import { timeOrNull } from '../settings-meetings/time';

const KINDS = [
  { kind: 'approval', label: 'A chat waits for my approval' },
  { kind: 'meeting', label: 'Meeting notes are ready' },
  { kind: 'brief', label: 'The morning brief is ready' },
  { kind: 'routine', label: 'A reminder or routine has a result' },
  { kind: 'tasks', label: 'Task lists (after a call, open tasks)' },
] as const;

const notifyOf = (value: Value): Record<string, boolean> =>
  value.notify && typeof value.notify === 'object' ? (value.notify as Record<string, boolean>) : {};

/**
 * The extension's WhatsApp choices that live in the browser (record `whatsapp-remote-settings`): what Ava messages
 * him about first, her quiet hours and voice replies. The browser applies them and passes the quiet hours on to
 * Ava Brain.
 */
export function WhatsAppNotices() {
  const { loaded, save, note } = useSettingsRecord('whatsapp-remote-settings');
  return (
    <RecordStatus loaded={loaded} note={note}>
      {value => {
        const notify = notifyOf(value);
        return (
          <Section title="Ava messages you first when" hint="In quiet hours she only messages you about approvals.">
            {KINDS.map(({ kind, label }) => (
              <Row key={kind} label={label}>
                <Toggle
                  label={label}
                  // A kind the browser never set is on, as in the extension
                  checked={notify[kind] !== false}
                  onChange={on => void save({ notify: { ...notify, [kind]: on } })}
                />
              </Row>
            ))}
            <Row label="Quiet hours">
              <span className="settings-times">
                Quiet from
                <input
                  className="settings-time"
                  type="time"
                  aria-label="Quiet from"
                  value={timeOrNull(value.quietStart) ?? ''}
                  onChange={event => timeOrNull(event.target.value) && void save({ quietStart: event.target.value })}
                />
                to
                <input
                  className="settings-time"
                  type="time"
                  aria-label="Quiet to"
                  value={timeOrNull(value.quietEnd) ?? ''}
                  onChange={event => timeOrNull(event.target.value) && void save({ quietEnd: event.target.value })}
                />
              </span>
            </Row>
            <Row
              label="Answer voice notes with a voice note"
              hint="She speaks in the voice chosen in Settings › Voice. Long answers come as text, and links follow as text.">
              <Toggle
                label="Answer voice notes with a voice note"
                checked={bool(value, 'voiceReplies')}
                onChange={voiceReplies => void save({ voiceReplies })}
              />
            </Row>
            <Row label="Answer typed messages with a voice note too">
              <Toggle
                label="Answer typed messages with a voice note too"
                checked={bool(value, 'voiceForText')}
                onChange={voiceForText => void save({ voiceForText })}
              />
            </Row>
          </Section>
        );
      }}
    </RecordStatus>
  );
}
