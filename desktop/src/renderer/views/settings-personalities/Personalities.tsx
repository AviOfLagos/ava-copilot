import { BUILTIN_PERSONALITIES, DEFAULT_PERSONALITY_ID } from '../../../../../src/storage/lib/personalities/builtins';
import { Section } from '../ui';
import { RecordStatus, TextField, text, useSettingsRecord } from '../settings-common/record';
import type { Value } from '../settings-common/record';

interface Listed {
  id: string;
  name: string;
  description: string;
  icon: string;
  builtIn: boolean;
}

/** Every personality as the extension lists it: the built-ins first, then his own. */
export function listPersonalities(value: Value): Listed[] {
  const custom = Array.isArray(value.custom) ? (value.custom as Partial<Listed>[]) : [];
  return [
    ...BUILTIN_PERSONALITIES.map(item => ({ ...item, builtIn: true })),
    ...custom
      .filter(item => typeof item?.id === 'string' && typeof item.name === 'string')
      .map(item => ({
        id: item.id!,
        name: item.name!,
        description: typeof item.description === 'string' ? item.description : '',
        icon: typeof item.icon === 'string' && item.icon ? item.icon : '💬',
        builtIn: false,
      })),
  ].map(({ id, name, description, icon, builtIn }) => ({ id, name, description, icon, builtIn }));
}

const CORE_FIELDS = [
  { key: 'character', label: 'Character' },
  { key: 'values', label: 'Values' },
  { key: 'purpose', label: 'Purpose and ambitions' },
] as const;

/**
 * Settings › Personalities & agents: Ava's core above the list, as in the extension, and which personality is in
 * force. Writing or deleting a personality stays in the extension, where its voices can be heard.
 */
export function PersonalitiesSettings() {
  const general = useSettingsRecord('general-settings');
  const core = useSettingsRecord('ava-core');
  const personalities = useSettingsRecord('personalities');
  const name =
    general.loaded.state === 'ok' && general.loaded.data ? text(general.loaded.data, 'assistantName', 'Ava') : 'Ava';
  return (
    <div className="settings-stack">
      <RecordStatus loaded={core.loaded} note={core.note}>
        {value => (
          <Section
            title={`${name}'s core`}
            hint={`Who ${name} is, whatever the personality: her character, values and purpose. A personality changes her tone; this stays. The safety rules always come first.`}>
            {CORE_FIELDS.map(field => (
              <div className="settings-block" key={field.key}>
                <span className="row-label">{field.label}</span>
                <TextField
                  label={field.label}
                  multiline
                  placeholder="Default"
                  value={text(value, field.key)}
                  onSave={next => void core.save({ [field.key]: next.trim(), updatedAt: Date.now() })}
                />
              </div>
            ))}
          </Section>
        )}
      </RecordStatus>
      <RecordStatus loaded={personalities.loaded} note={personalities.note}>
        {value => {
          const active = text(value, 'activeId', DEFAULT_PERSONALITY_ID);
          const all = listPersonalities(value);
          const inForce = all.some(item => item.id === active) ? active : DEFAULT_PERSONALITY_ID;
          return (
            <Section
              title="Personalities"
              hint="How the assistant thinks and talks in chats, by voice and in the morning brief. New ones and their voices are made in Ava Copilot’s Settings in Chrome.">
              <ul className="settings-list" aria-label="All personalities">
                {all.map(item => (
                  <li key={item.id}>
                    <span className="settings-icon" aria-hidden>
                      {item.icon}
                    </span>
                    <span className="row-words">
                      <span className="row-label">{item.name}</span>
                      {item.description ? <span className="row-hint">{item.description}</span> : null}
                    </span>
                    {item.builtIn ? <span className="chip chip-muted">Built-in</span> : null}
                    {item.id === inForce ? (
                      <span className="chip chip-ok">
                        <span className="dot" aria-hidden />
                        Active
                      </span>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Use ${item.name}`}
                        onClick={() => void personalities.save({ activeId: item.id })}>
                        Use
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          );
        }}
      </RecordStatus>
    </div>
  );
}
