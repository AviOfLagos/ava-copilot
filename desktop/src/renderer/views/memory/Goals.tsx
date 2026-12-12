import { useState } from 'react';
import { useSettingsRecord } from '../settings-common/record';
import { goalsOf, insightsOf } from './about';

/** His current goals, which he can delete, and what Ava noticed lately: the foot of the Memory page. */
export function Goals() {
  const { loaded, save, note } = useSettingsRecord('about-you');
  const [armed, setArmed] = useState<string | null>(null);
  // Not sent by the browser yet: the page already says so
  if (loaded.state !== 'ok' || !loaded.data) return null;
  const goals = goalsOf(loaded.data);
  const insights = insightsOf(loaded.data);
  return (
    <>
      {note ? (
        <div className="note note-error note-wide" role="alert">
          {note}
        </div>
      ) : null}
      {goals.length ? (
        <section className="memory-group" aria-label="Current goals">
          <h2>Current goals</h2>
          <ul className="work-list">
            {goals.map(goal => (
              <li key={goal.id} className="work-item">
                <span className="work-words">
                  <span className="work-body">{goal.text}</span>
                  <span className="work-meta muted">{goal.source === 'user' ? 'yours' : 'from your recent work'}</span>
                </span>
                <span className="actions">
                  <button
                    type="button"
                    className="ghost"
                    aria-label={armed === goal.id ? 'Click again to delete' : `Delete the goal “${goal.text}”`}
                    onBlur={() => setArmed(null)}
                    onClick={() =>
                      armed === goal.id
                        ? void save({ goals: goals.filter(item => item.id !== goal.id) })
                        : setArmed(goal.id)
                    }>
                    {armed === goal.id ? 'Click again to delete' : 'Delete'}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {insights.length ? (
        <section className="memory-group" aria-label="Lately">
          <h2>Lately</h2>
          <ul className="work-list">
            {insights.map(item => (
              <li key={item.id} className="work-item">
                <span className="work-body">{item.text}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
