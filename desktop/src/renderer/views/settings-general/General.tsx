import { Row, Section, Toggle } from '../ui';
import { NumberField, RecordStatus, TextField, bool, num, text, useSettingsRecord } from '../settings-common/record';

// The extension's rule (src/storage/lib/settings/assistant.ts): letters, spaces, apostrophes and hyphens, up to 24
const ASSISTANT_NAME = /^\p{L}[\p{L}\p{M} '-]*$/u;
export function assistantNameProblem(raw: string): string | null {
  const name = raw.replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (!name) return 'Give it a name.';
  if ([...name].length > 24) return 'Up to 24 characters.';
  if (!ASSISTANT_NAME.test(name)) return 'Letters, spaces, apostrophes and hyphens only.';
  return null;
}

const LIMITS = [
  { key: 'maxSteps', label: 'Steps per task', hint: 'Ava stops a task after this many steps.', min: 1, max: 50 },
  { key: 'maxActionsPerStep', label: 'Actions per step', hint: 'How much she does in one step.', min: 1, max: 50 },
  {
    key: 'maxFailures',
    label: 'Failures before she stops',
    hint: 'This many in a row ends the task.',
    min: 1,
    max: 10,
  },
  {
    key: 'planningInterval',
    label: 'Steps between new plans',
    hint: 'How often she thinks the plan through again.',
    min: 1,
    max: 20,
  },
  {
    key: 'minWaitPageLoad',
    label: 'Wait after a page loads',
    hint: 'In milliseconds, from 250 to 5000.',
    min: 250,
    max: 5000,
    step: 50,
  },
] as const;

/**
 * Settings › General: Names, How it writes, Spending (Look sits above them, in SettingsPage). What waits for his
 * click and the permission rules stay in the extension: changing them widens access.
 */
export function GeneralSettings() {
  const { loaded, save, note } = useSettingsRecord('general-settings');
  return (
    <div className="settings-stack">
      <RecordStatus loaded={loaded} note={note}>
        {value => (
          <Section title="Names">
            <Row label="Assistant name" hint="What it’s called in the panel and out loud.">
              <TextField
                label="Assistant name"
                value={text(value, 'assistantName', 'Ava')}
                check={assistantNameProblem}
                onSave={name => void save({ assistantName: name.replace(/\s+/g, ' ').trim() })}
              />
            </Row>
          </Section>
        )}
      </RecordStatus>
      <RecordStatus loaded={loaded} note={null}>
        {value => (
          <>
            <Section title="How it writes">
              <Row
                label="Brief answers"
                hint="Ava and every agent lead with the point, in about three sentences unless you ask for more. Spoken answers are shorter still.">
                <Toggle
                  label="Brief answers"
                  // On unless turned off (#44): a record from before the setting reads as on
                  checked={(value as { briefAnswers?: unknown }).briefAnswers !== false}
                  onChange={briefAnswers => void save({ briefAnswers })}
                />
              </Row>
              <div className="settings-block">
                <span className="row-label">Response style</span>
                <span className="row-hint">
                  How the agents write their answers to you. Leave empty to apply no style.
                </span>
                <TextField
                  label="Response style"
                  multiline
                  value={text(value, 'stylePrompt')}
                  onSave={stylePrompt => void save({ stylePrompt })}
                />
              </div>
            </Section>
            <Section title="Spending">
              <Row
                label="Daily cap"
                hint="The agent pauses when today's model cost reaches this amount. 0 means no cap.">
                <span className="muted">$</span>
                <NumberField
                  label="Daily cap"
                  value={num(value, 'dailyCostCapUsd', 5)}
                  // No cap at all (0) is set in your browser: lifting it is the extension's own click
                  min={0.01}
                  max={1000}
                  step={0.5}
                  onSave={dailyCostCapUsd => void save({ dailyCostCapUsd })}
                />
              </Row>
            </Section>
          </>
        )}
      </RecordStatus>
    </div>
  );
}

/** Settings › Advanced: how the browser agent works, for someone who wants to tune it. */
export function BrowserAgentSettings() {
  const { loaded, save, note } = useSettingsRecord('general-settings');
  return (
    <div className="settings-stack">
      <RecordStatus loaded={loaded} note={note}>
        {value => (
          <Section title="Browser agent limits" hint="How Ava works on web pages.">
            <Row
              label="Show what it clicks"
              hint="Numbered boxes over the page while it works. Vision mode always shows them.">
              <Toggle
                label="Show what it clicks"
                checked={bool(value, 'displayHighlights')}
                onChange={displayHighlights => void save({ displayHighlights })}
              />
            </Row>
            {LIMITS.map(limit => (
              <Row key={limit.key} label={limit.label} hint={limit.hint}>
                <NumberField
                  label={limit.label}
                  value={num(value, limit.key)}
                  min={limit.min}
                  max={limit.max}
                  step={'step' in limit ? limit.step : 1}
                  onSave={next => void save({ [limit.key]: Math.round(next) })}
                />
              </Row>
            ))}
            <Row label="Let the model see the page" hint="Sends a picture of the page: better results, higher cost.">
              <Toggle
                label="Let the model see the page"
                checked={bool(value, 'useVision')}
                // As the extension's store does: vision needs the boxes
                onChange={useVision => void save(useVision ? { useVision, displayHighlights: true } : { useVision })}
              />
            </Row>
            <Row label="Replay past tasks" hint="Keeps the steps of a task so it can be run again. Experimental.">
              <Toggle
                label="Replay past tasks"
                checked={bool(value, 'replayHistoricalTasks')}
                onChange={replayHistoricalTasks => void save({ replayHistoricalTasks })}
              />
            </Row>
          </Section>
        )}
      </RecordStatus>
    </div>
  );
}
