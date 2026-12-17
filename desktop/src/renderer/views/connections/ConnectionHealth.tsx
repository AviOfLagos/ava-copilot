import { DESKTOP_CONNECTIONS_ROUTES, desktopConnectionsHealthReplySchema } from '@protocol';
import type { ConnectionHealth } from '@protocol';
import { useState } from 'react';
import { callView, Row, Section, Status, useView } from '../ui';
import { fixingWords, HEALTH_TITLE, healthSummary, shownHealth, STATE_WORDS } from './health-text';

/**
 * Connection health (#12): each connection OK or needing attention, in plain words, with its one fix. Ava Brain
 * checks every two minutes and files an Inbox item when one that worked stops; "Check now" asks again at once.
 */
export function ConnectionHealthList({ active }: { active: boolean }) {
  const { loaded, reload } = useView(DESKTOP_CONNECTIONS_ROUTES.health, desktopConnectionsHealthReplySchema, {
    active,
    everyMs: 15_000,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (path: string, body: unknown, label: string) => {
    setBusy(label);
    setError(null);
    try {
      await callView(path, body, desktopConnectionsHealthReplySchema);
    } catch (failed) {
      setError((failed as Error).message);
    } finally {
      setBusy(null);
      reload();
    }
  };
  const fix = (item: ConnectionHealth) =>
    item.fix ? run(DESKTOP_CONNECTIONS_ROUTES.fix, { fix: item.fix }, fixingWords(item)) : undefined;

  return (
    <Status loaded={loaded}>
      {reply => (
        <Section title={HEALTH_TITLE} hint={healthSummary(reply)}>
          {shownHealth(reply.items).map(item => (
            <Row key={item.id} label={item.name} hint={item.line}>
              <span className="conn-actions" data-connection={item.id}>
                <span className={item.state === 'ok' ? 'chip chip-ok' : 'chip chip-hold'}>
                  <span className="dot" aria-hidden="true" />
                  {STATE_WORDS[item.state]}
                </span>
                {item.state === 'attention' && item.fix && item.fixLabel ? (
                  <button type="button" className="primary" disabled={busy !== null} onClick={() => void fix(item)}>
                    {item.fixLabel}
                  </button>
                ) : null}
              </span>
            </Row>
          ))}
          {busy ? (
            <div className="note note-hold" role="status">
              {busy}
            </div>
          ) : null}
          {error ? <div className="note note-error">{error}</div> : null}
          <div className="conn-actions">
            <button
              type="button"
              className="ghost"
              disabled={busy !== null}
              onClick={() => void run(DESKTOP_CONNECTIONS_ROUTES.health, { fresh: true }, 'Checking…')}>
              Check now
            </button>
          </div>
        </Section>
      )}
    </Status>
  );
}
