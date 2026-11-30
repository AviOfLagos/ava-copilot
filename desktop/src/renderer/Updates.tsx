import { useCallback, useEffect, useState } from 'react';
import type { UpdateView } from '../main/update-rules';

const when = (at: number) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/** Settings › Updates (D8): the version he has, whether a newer Ava is out, and his click to install it. */
export function Updates() {
  const [view, setView] = useState<UpdateView | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => void window.ava.update().then(setView), []);
  useEffect(() => {
    read();
    // While it checks or installs, the line moves on by itself
    const timer = setInterval(read, 2000);
    return () => clearInterval(timer);
  }, [read]);

  const act = async (run: () => Promise<UpdateView>) => {
    setBusy(true);
    setView(await run());
    setBusy(false);
  };

  if (!view) return null;
  const { status } = view;
  const line =
    status.state === 'checking'
      ? 'Looking for a newer Ava…'
      : status.state === 'current'
        ? `Ava is up to date. Looked ${when(status.checkedAt)}.`
        : status.state === 'available'
          ? `Ava ${status.version} is out.`
          : status.state === 'installing'
            ? `Installing Ava ${status.version}: ${status.step}…`
            : status.state === 'error'
              ? status.message
              : 'Not looked yet.';

  return (
    <section aria-labelledby="updates-title">
      <h2 id="updates-title">Updates</h2>
      <p className="muted">{`This is Ava ${view.version}.`}</p>
      {view.why ? <div className="note note-hold">{view.why}</div> : null}
      <p className={status.state === 'error' ? 'note note-error' : ''}>{line}</p>
      {status.state === 'available' && status.notes ? <p className="muted">{status.notes}</p> : null}
      <div className="actions">
        {status.state === 'available' && view.canUpdate ? (
          <button type="button" className="primary" disabled={busy} onClick={() => void act(window.ava.updateInstall)}>
            {`Install Ava ${status.version} and restart`}
          </button>
        ) : null}
        <button
          type="button"
          className="ghost"
          disabled={busy || status.state === 'checking' || status.state === 'installing'}
          onClick={() => void act(window.ava.updateCheck)}>
          Check now
        </button>
      </div>
      <label className="switch">
        <input
          type="checkbox"
          checked={view.auto}
          onChange={event => void act(() => window.ava.updateAuto(event.target.checked))}
        />
        Look for updates by itself (twice a day; installs only when you click)
      </label>
    </section>
  );
}
