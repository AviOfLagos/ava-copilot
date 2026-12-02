import { Check, Circle, Minus } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { CALENDAR_ACCESS, DESKTOP_CALENDAR_ROUTES } from '@protocol';
import type { CalendarAccess } from '@protocol';
import type { ReadyView } from '../main/ready';
import type { BrainView } from '../shared/ipc';
import { readyRows } from './ready-text';
import type { ReadyRow } from './ready-text';
import { Icon } from './icons';

const MARK: Record<ReadyRow['state'], LucideIcon> = { done: Check, todo: Circle, off: Minus };

async function calendarAccess(request: boolean): Promise<CalendarAccess | null> {
  const reply = await window.ava.view(request ? DESKTOP_CALENDAR_ROUTES.request : DESKTOP_CALENDAR_ROUTES.status);
  if (!reply.ok) return null;
  const access = (reply.data as { access?: unknown } | null)?.access;
  return CALENDAR_ACCESS.includes(access as CalendarAccess) ? (access as CalendarAccess) : null;
}

/**
 * "Get Ava ready" (docs/desktop-app.md §7.11): on first open, and in Settings. Ava has made its folders and started
 * Ava Brain; this shows that, and asks macOS for what only he can allow. Every prompt is macOS's own.
 */
export function Ready({
  brain,
  first,
  onDone,
  onSettings,
}: {
  brain: BrainView | null;
  first: boolean;
  onDone?: () => void;
  onSettings: () => void;
}) {
  const [view, setView] = useState<ReadyView | null>(null);
  const [calendar, setCalendar] = useState<CalendarAccess | null>(null);
  const [busy, setBusy] = useState(false);
  const brainOn = brain?.state === 'on';

  const read = useCallback(async () => {
    setView(await window.ava.ready());
    setCalendar(await calendarAccess(false));
  }, []);
  useEffect(() => {
    void read();
    // A permission changed in System Settings, or Chrome connected, shows without a click
    const timer = setInterval(() => void read(), 4000);
    return () => clearInterval(timer);
  }, [read, brainOn]);

  if (!view) return null;
  const rows = readyRows({ brain, microphone: view.microphone, calendar });
  const askable = rows.filter(row => row.askable);

  const ask = async (id: ReadyRow['id']) => {
    if (id === 'microphone') await window.ava.readyMicrophone();
    if (id === 'calendar') setCalendar(await calendarAccess(true));
  };
  const allowAll = async () => {
    setBusy(true);
    // One macOS prompt after another, each his answer
    for (const row of askable) await ask(row.id);
    await read();
    setBusy(false);
  };

  return (
    <section aria-labelledby="ready-title" className="ready">
      <h2 id="ready-title">Get Ava ready</h2>
      <p className="muted">
        Ava sets up everything it can by itself. macOS asks you to allow a few things, and your API key is the only
        thing to type.
      </p>
      <ul className="rows">
        {rows.map(row => (
          <li key={row.id} data-state={row.state}>
            <span aria-hidden className="ready-mark">
              <Icon icon={MARK[row.state]} size={14} />
            </span>
            <span>
              <strong>{row.title}</strong>
              <br />
              <span className="muted">{row.line}</span>
            </span>
            {row.askable ? (
              <button type="button" className="ghost" disabled={busy} onClick={() => void ask(row.id).then(read)}>
                Allow
              </button>
            ) : row.id === 'model' && row.state !== 'done' ? (
              <button type="button" className="ghost" onClick={onSettings}>
                Add a key
              </button>
            ) : (
              <span />
            )}
          </li>
        ))}
      </ul>
      <h3>Folders</h3>
      <p className="muted">Made for you. Change nothing unless you want to.</p>
      <ul className="rows">
        {view.folders.map(folder => (
          <li key={folder.id}>
            <span aria-hidden className="ready-mark">
              <Icon icon={folder.made ? Check : Circle} size={14} />
            </span>
            <span>
              <strong>{folder.label}</strong>
              <br />
              <span className="muted">{folder.made ? folder.path : `${folder.path} could not be made.`}</span>
            </span>
            {folder.made ? (
              <button type="button" className="ghost" onClick={() => void window.ava.readyShow(folder.id)}>
                Show
              </button>
            ) : (
              <span />
            )}
          </li>
        ))}
      </ul>
      <div className="actions">
        {askable.length ? (
          <button type="button" className="primary" disabled={busy} onClick={() => void allowAll()}>
            Allow everything
          </button>
        ) : null}
        {first ? (
          <button
            type="button"
            className={askable.length ? 'ghost' : 'primary'}
            onClick={() => void window.ava.readyDone().then(() => onDone?.())}>
            {askable.length ? 'Later' : 'Start using Ava'}
          </button>
        ) : null}
      </div>
    </section>
  );
}
