import type { KeysView } from '@protocol';
import { useState } from 'react';
import { activityLine, ago, left, outcomeTone, runState } from './keys-text';

/**
 * Ava Keys in the app (#61, docs/ava-keys.md §9): what agents ask him to do by hand (Done or "I can't" here instead
 * of a dialog), runs in progress, each agent with its off switch, and the log of names. Touch ID stays offboard's
 * own prompt: nothing here approves a secret.
 */
export function Keys({ view, now, onChanged }: { view: KeysView | null; now: number; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const act = async (key: string, run: () => Promise<{ ok: boolean; message?: string }>) => {
    setBusy(key);
    setError(null);
    const result = await run();
    setBusy(null);
    if (!result.ok) setError(result.message ?? 'Ava Brain did not take it.');
    onChanged();
  };

  if (!view) {
    return (
      <main className="keys">
        <div className="note note-hold">
          Ava Brain is not answering, so Ava Keys cannot be shown. Agents still ask with a dialog.
        </div>
      </main>
    );
  }

  return (
    <main className="keys">
      {error ? <div className="note note-error">{error}</div> : null}

      <section aria-labelledby="keys-asks">
        <h2 id="keys-asks">Waiting for you</h2>
        {view.asks.length === 0 ? (
          <p className="muted">Nothing. When an agent needs you to do something by hand, it shows here.</p>
        ) : (
          view.asks.map(ask => (
            <article key={ask.id} className="card card-hold">
              <header>
                <strong>{ask.agent}</strong> asks: {ask.purpose}
                <span className="muted"> · {left(ask.until, now)}</span>
              </header>
              <ol>
                {ask.steps.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy === ask.id}
                  onClick={() => void act(ask.id, () => window.ava.keysAnswer(ask.id, 'done'))}>
                  Done
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy === ask.id}
                  onClick={() => void act(ask.id, () => window.ava.keysAnswer(ask.id, 'cant'))}>
                  I can’t
                </button>
              </div>
            </article>
          ))
        )}
      </section>

      {view.runs.length ? (
        <section aria-labelledby="keys-live">
          <h2 id="keys-live">Live</h2>
          <ul className="rows">
            {view.runs.map(run => (
              <li key={run.id}>
                <span className={`chip chip-${run.state === 'waiting' ? 'hold' : outcomeTone(run.state)}`}>
                  <span className="dot" aria-hidden />
                  {runState(run.state)}
                </span>
                <span>
                  <strong>{run.agent}</strong> {run.label}
                </span>
                <span className="muted">{ago(run.at, now)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="keys-agents">
        <h2 id="keys-agents">Agents</h2>
        {view.agents.length === 0 ? (
          <p className="muted">No agent has used Ava Keys yet.</p>
        ) : (
          <ul className="rows">
            {view.agents.map(agent => (
              <li key={agent.name}>
                <strong>{agent.name}</strong>
                <span className="muted">
                  {agent.lastSeen ? `last used ${ago(agent.lastSeen, now)}` : 'not used yet'}
                </span>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={!agent.off}
                    disabled={busy === agent.name}
                    aria-label={`${agent.name} may use Ava Keys`}
                    onChange={event =>
                      void act(agent.name, () => window.ava.keysAgent(agent.name, !event.target.checked))
                    }
                  />
                  {agent.off ? 'Off' : 'On'}
                </label>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="keys-log">
        <h2 id="keys-log">Activity</h2>
        {view.vaultMessage ? <p className="muted">{view.vaultMessage}</p> : null}
        {view.activity.length === 0 ? (
          <p className="muted">Nothing yet.</p>
        ) : (
          <ul className="rows log">
            {view.activity.map((entry, index) => {
              const line = activityLine(entry);
              return (
                <li key={`${entry.at}-${index}`}>
                  <span className="muted">{ago(entry.at, now)}</span>
                  <span>
                    <strong>{line.who}</strong> {line.what}
                    {line.names ? <span className="muted"> · {line.names}</span> : null}
                  </span>
                  <span className={`chip chip-${outcomeTone(line.outcome)}`}>
                    <span className="dot" aria-hidden />
                    {line.outcome}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
}
