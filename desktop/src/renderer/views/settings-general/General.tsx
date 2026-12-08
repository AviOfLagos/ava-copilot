import { Row, Section, Toggle } from '../ui';
import { NumberField, RecordStatus, TextField, bool, num, text, useSettingsRecord } from '../settings-common/record';
import { LookSection } from '../settings-look/LookSection';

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
  { key: 'maxSteps', label: 'Max Steps per Task', hint: 'Step limit per task', min: 1, max: 50 },
  { key: 'maxActionsPerStep', label: 'Max Actions per Step', hint: 'Action limit per step', min: 1, max: 50 },
  {
    key: 'maxFailures',
    label: 'Failure Tolerance',
    hint: 'How many consecutive failures before stopping',
    min: 1,
    max: 10,
  },
  {
    key: 'planningInterval',
    label: 'Replanning Frequency',
    hint: 'Reconsider and update the plan every [Number] steps',
    min: 1,
    max: 20,
  },
  {
    key: 'minWaitPageLoad',
    label: 'Page Load Wait Time',
    hint: 'Minimum wait time after page loads (250-5000ms)',
    min: 250,
    max: 5000,
    step: 50,
  },
] as const;

/**
 * Settings › General, in the extension's order: Names, Look, How it writes, Spending, While it works, Browser agent
 * limits. What waits for his click and the permission rules stay in the extension: changing them widens access.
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
      <LookSection />
      <RecordStatus loaded={loaded} note={null}>
        {value => (
          <>
            <Section title="How it writes">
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
            <Section title="While it works">
              <Row
                label="Show what it clicks"
                hint="Numbered boxes over the page while it works. Vision mode always shows them.">
                <Toggle
                  label="Show what it clicks"
                  checked={bool(value, 'displayHighlights')}
                  onChange={displayHighlights => void save({ displayHighlights })}
                />
              </Row>
            </Section>
            <Section title="Browser agent limits">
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
              <Row label="Enable Vision" hint="Use vision capability of LLMs (consumes more tokens for better results)">
                <Toggle
                  label="Enable Vision"
                  checked={bool(value, 'useVision')}
                  // As the extension's store does: vision needs the boxes
                  onChange={useVision => void save(useVision ? { useVision, displayHighlights: true } : { useVision })}
                />
              </Row>
              <Row
                label="Replay Historical Tasks( experimental )"
                hint="Enable storing and replaying of agent step history (experimental, may have issues)">
                <Toggle
                  label="Replay Historical Tasks"
                  checked={bool(value, 'replayHistoricalTasks')}
                  onChange={replayHistoricalTasks => void save({ replayHistoricalTasks })}
                />
              </Row>
            </Section>
          </>
        )}
      </RecordStatus>
    </div>
  );
}
