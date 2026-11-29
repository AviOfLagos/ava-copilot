import { Row, Section, Toggle } from '../ui';
import { RecordStatus, bool, useSettingsRecord } from '../settings-common/record';

/**
 * Settings › Privacy & safety › Hosted tracing, the same record as the extension's. The firewall's site rules and the
 * skills stay in the extension: they are about pages.
 */
export function PrivacySettings() {
  const { loaded, save, note } = useSettingsRecord('tracing-settings');
  return (
    <div className="settings-stack">
      <RecordStatus loaded={loaded} note={note}>
        {value => (
          <Section
            title="Hosted tracing"
            hint="Here they can only be turned off. Turning one on sends text out of this computer, so it is done in Ava Copilot’s Settings in Chrome.">
            <Row
              label="Send agent traces to Suture"
              hint="Off by default. When on, and only in a build that carries a Suture key, each planner and navigator call sends its timing, model name and token counts to the hosted Suture project (suture.nexprove.com) so its quality can be checked. Nothing is sent while this is off.">
              <Toggle
                label="Send agent traces to Suture"
                checked={bool(value, 'hostedEnabled')}
                disabled={!bool(value, 'hostedEnabled')}
                onChange={hostedEnabled => void save({ hostedEnabled })}
              />
            </Row>
            <Row
              label="Include the text of prompts and replies"
              hint="Off by default. Chats can contain what other people send you on WhatsApp, so keep this off unless you accept that text leaving this computer.">
              <Toggle
                label="Include the text of prompts and replies"
                checked={bool(value, 'captureContent')}
                disabled={!bool(value, 'captureContent')}
                onChange={captureContent => void save({ captureContent })}
              />
            </Row>
          </Section>
        )}
      </RecordStatus>
    </div>
  );
}
