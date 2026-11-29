import { useState } from 'react';
import { Section } from '../ui';
import { RecordStatus, text, useSettingsRecord } from '../settings-common/record';
import { FACT_CATEGORIES, addFact, confirmFact, factsOf, goalsOf, insightsOf, removeFact } from './facts';
import type { Fact, FactCategory } from './facts';

const CATEGORY_LABEL: Record<FactCategory, string> = {
  name: 'Name',
  role: 'Role',
  company: 'Company',
  person: 'Person',
  preference: 'Preference',
  goal: 'Goal',
  other: 'Other',
};
const SOURCE_LABEL: Record<Fact['source'], string> = {
  said: 'you said it',
  confirmed: 'you confirmed it',
  settings: 'added here',
};

/** Deleting asks for a second click, as in the extension. */
function DeleteButton({ label, onDelete }: { label: string; onDelete: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className="ghost"
      aria-label={armed ? 'Click again to delete' : label}
      onBlur={() => setArmed(false)}
      onClick={() => (armed ? onDelete() : setArmed(true))}>
      {armed ? 'Click again to delete' : 'Delete'}
    </button>
  );
}

/**
 * Settings › Memory › About you: what Ava knows about him, what waits for his OK, his current goals and what she
 * noticed lately. History, the memory index and backups stay in the extension: they are its database.
 */
export function AboutYouSettings() {
  const general = useSettingsRecord('general-settings');
  const about = useSettingsRecord('about-you');
  const [draft, setDraft] = useState('');
  const [category, setCategory] = useState<FactCategory>('other');
  const name =
    general.loaded.state === 'ok' && general.loaded.data ? text(general.loaded.data, 'assistantName', 'Ava') : 'Ava';
  return (
    <div className="settings-stack">
      <RecordStatus loaded={about.loaded} note={about.note}>
        {value => {
          const facts = factsOf(value);
          const active = facts.filter(fact => fact.status === 'active');
          const proposed = facts.filter(fact => fact.status === 'proposed');
          const goals = goalsOf(value);
          const insights = insightsOf(value);
          const add = () => {
            const next = addFact(facts, draft, category, Date.now(), `fact-${crypto.randomUUID()}`);
            if (!next) return;
            void about.save({ facts: next });
            setDraft('');
          };
          return (
            <>
              <Section
                title="About you"
                hint={`What ${name} knows about you. She adds to it when you tell her something lasting; change or delete anything here.`}>
                {active.length ? (
                  <ul className="settings-list" aria-label={`What ${name} knows about you`}>
                    {active.map(fact => (
                      <li key={fact.id}>
                        <span className="row-words">
                          <span>{fact.text}</span>
                          <span className="row-hint">
                            {CATEGORY_LABEL[fact.category] ?? 'Other'} · {SOURCE_LABEL[fact.source] ?? ''}
                          </span>
                        </span>
                        <DeleteButton
                          label={`Delete “${fact.text}”`}
                          onDelete={() => void about.save({ facts: removeFact(facts, fact.id) })}
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="empty-line">Nothing yet. Tell {name} about yourself, or add a fact here.</p>
                )}
                <form
                  className="settings-add"
                  onSubmit={event => {
                    event.preventDefault();
                    add();
                  }}>
                  <input
                    aria-label="Fact"
                    value={draft}
                    maxLength={280}
                    placeholder="e.g. Runs a small design studio"
                    onChange={event => setDraft(event.target.value)}
                  />
                  <select
                    aria-label="Kind"
                    value={category}
                    onChange={event => setCategory(event.target.value as FactCategory)}>
                    {FACT_CATEGORIES.map(item => (
                      <option key={item} value={item}>
                        {CATEGORY_LABEL[item]}
                      </option>
                    ))}
                  </select>
                  <button type="submit" disabled={!draft.trim()}>
                    Add a fact
                  </button>
                </form>
              </Section>
              {proposed.length ? (
                <Section
                  title="Waiting for your OK"
                  hint={`${name} picked these up from somewhere other than your own words. They are not used until you confirm them.`}>
                  <ul className="settings-list">
                    {proposed.map(fact => (
                      <li key={fact.id}>
                        <span className="row-words">
                          <span>{fact.text}</span>
                          <span className="row-hint">not confirmed</span>
                        </span>
                        <button
                          type="button"
                          aria-label={`Confirm “${fact.text}”`}
                          onClick={() => void about.save({ facts: confirmFact(facts, fact.id, Date.now()) })}>
                          Confirm
                        </button>
                        <DeleteButton
                          label={`Delete “${fact.text}”`}
                          onDelete={() => void about.save({ facts: removeFact(facts, fact.id) })}
                        />
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}
              <Section title="Current goals">
                {goals.length ? (
                  <ul className="settings-list">
                    {goals.map(goal => (
                      <li key={goal.id}>
                        <span className="row-words">
                          <span>{goal.text}</span>
                          <span className="row-hint">{goal.source === 'user' ? 'yours' : 'from your recent work'}</span>
                        </span>
                        <DeleteButton
                          label={`Delete the goal “${goal.text}”`}
                          onDelete={() => void about.save({ goals: goals.filter(item => item.id !== goal.id) })}
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="empty-line">
                    No goals yet. They come from your recent work each morning, or add your own.
                  </p>
                )}
              </Section>
              {insights.length ? (
                <Section title="Lately">
                  <ul className="settings-list">
                    {insights.map(item => (
                      <li key={item.id}>{item.text}</li>
                    ))}
                  </ul>
                </Section>
              ) : null}
            </>
          );
        }}
      </RecordStatus>
    </div>
  );
}
