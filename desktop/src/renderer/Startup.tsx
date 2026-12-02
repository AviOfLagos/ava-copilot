import { useEffect, useState } from 'react';
import type { StartupView } from '../main/startup';

const NEEDS_APPROVAL =
  'macOS is waiting for your OK: open System Settings › General › Login Items & Extensions and turn Ava on.';

/** Settings › Startup: Ava opens when you log in, and opens again if it stops without being quit. */
export function Startup() {
  const [view, setView] = useState<StartupView | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.ava.startup().then(setView);
  }, []);
  if (!view) return null;
  const waiting = view.login === 'requires-approval' || view.watcher === 'requires-approval';
  const line = !view.on
    ? 'Ava opens only when you open it.'
    : waiting
      ? NEEDS_APPROVAL
      : view.watcher === null
        ? 'Ava opens when you log in. (This copy runs from source, so nothing reopens it.)'
        : 'Ava opens when you log in, and opens again by itself if it is stopped without you quitting it.';
  return (
    <section aria-labelledby="startup-title">
      <h2 id="startup-title">Startup</h2>
      <p className={waiting ? 'note note-hold' : 'muted'}>{line}</p>
      <label className="switch">
        <input
          type="checkbox"
          checked={view.on}
          disabled={busy}
          onChange={async event => {
            setBusy(true);
            setView(await window.ava.setStartup(event.target.checked));
            setBusy(false);
          }}
        />
        Keep Ava running: open it at login and if it stops (so WhatsApp is answered)
      </label>
    </section>
  );
}
