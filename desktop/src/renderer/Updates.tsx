import { useCallback, useEffect, useState } from 'react';
import type { UpdateView } from '../main/update-rules';
import { updateWords } from './update-text';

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
  const words = updateWords(view);
  return (
    <section aria-labelledby="updates-title">
      <h2 id="updates-title">Updates</h2>
      <p className="muted">{`This is Ava ${view.version}.`}</p>
      {words.why ? <p className="muted">{words.why}</p> : null}
      {words.line ? <p className={words.error ? 'note note-error' : ''}>{words.line}</p> : null}
      {status.state === 'available' && status.notes ? <p className="muted">{status.notes}</p> : null}
      {words.controls ? (
        <>
          <div className="actions">
            {status.state === 'available' && view.canUpdate ? (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void act(window.ava.updateInstall)}>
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
        </>
      ) : null}
    </section>
  );
}
