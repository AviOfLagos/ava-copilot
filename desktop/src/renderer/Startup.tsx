import { useEffect, useState } from 'react';
import type { StartupView } from '../main/startup';
import type { KeepRunningView, StayAwakeView } from '../shared/ipc';
import { watcherLine } from './keep-running-text';

const NEEDS_APPROVAL =
  'macOS is waiting for your OK: open System Settings › General › Login Items & Extensions and turn Ava on.';

/** Settings › Startup: Ava opens when you log in, and opens again if it stops (only "Turn Ava off" keeps it closed). */
export function Startup() {
  const [view, setView] = useState<StartupView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keep, setKeep] = useState<KeepRunningView | null>(null);
  const [awake, setAwake] = useState<StayAwakeView | null>(null);
  useEffect(() => {
    window.ava
      .startup()
      .then(setView)
      .catch(() => setError('Ava could not read how it starts. Reopen Ava and try again.'));
    const read = () =>
      void window.ava
        .keepRunning()
        .then(setKeep)
        .catch(() => undefined);
    const readAwake = () =>
      void window.ava
        .stayAwake?.()
        .then(setAwake)
        .catch(() => undefined);
    read();
    readAwake();
    const awakeTimer = setInterval(readAwake, 5_000);
    const timer = setInterval(read, 10_000);
    return () => {
      clearInterval(timer);
      clearInterval(awakeTimer);
    };
  }, []);
  if (!view) return error ? <p className="note note-error">{error}</p> : null;
  const waiting = view.login === 'requires-approval' || view.watcher === 'requires-approval';
  // macOS did not take it (or this copy has no watcher inside): not the same as working
  const refused = [view.login, view.watcher].some(status => status === 'not-registered' || status === 'not-found');
  const line = !view.on
    ? 'Ava opens only when you open it.'
    : waiting
      ? NEEDS_APPROVAL
      : refused
        ? 'macOS did not take Ava’s login item. Turn the switch off and on again, or reinstall Ava.'
        : view.watcher === null
          ? 'Ava opens when you log in. (This copy runs from source, so nothing reopens it.)'
          : 'Ava opens when you log in, and opens again by itself if it stops or is quit. Only “Turn Ava off” in the menu bar keeps it closed.';
  const watcher = keep && view.on ? watcherLine(keep, Date.now()) : null;
  return (
    <section aria-labelledby="startup-title">
      <h2 id="startup-title">Startup</h2>
      <p className={refused && view.on && !waiting ? 'note note-error' : waiting ? 'note note-hold' : 'muted'}>
        {line}
      </p>
      {watcher ? (
        <p className={keep?.watcher.state === 'not-running' ? 'note note-error' : 'muted'}>{watcher}</p>
      ) : null}
      {error ? <p className="note note-error">{error}</p> : null}
      <label className="switch">
        <input
          type="checkbox"
          checked={view.on}
          disabled={busy}
          onChange={async event => {
            setBusy(true);
            setError(null);
            try {
              setView(await window.ava.setStartup(event.target.checked));
            } catch {
              setError('That did not save. Try again.');
            } finally {
              setBusy(false);
            }
          }}
        />
        Keep Ava running: open it at login and if it stops (so WhatsApp is answered)
      </label>
      {awake ? (
        <>
          <label className="switch">
            <input
              type="checkbox"
              checked={awake.on}
              onChange={async event => {
                setError(null);
                try {
                  setAwake(await window.ava.setStayAwake(event.target.checked));
                } catch {
                  setError('That did not save. Try again.');
                }
              }}
            />
            Keep the Mac awake while Ava works
          </label>
          <p className={awake.hold ? 'note' : 'muted'} role="status">
            {awake.line}
          </p>
        </>
      ) : null}
      <div className="actions">
        <button type="button" onClick={() => void window.ava.restart()}>
          Restart Ava
        </button>
      </div>
    </section>
  );
}
