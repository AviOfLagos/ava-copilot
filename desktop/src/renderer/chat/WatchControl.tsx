import { Eye } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DESKTOP_JOB_ROUTES, desktopJobReplySchema, desktopJobWatchingReplySchema } from '@protocol';
import type { Job } from '@protocol';
import { Icon } from '../icons';
import { callView } from '../views/ui';
import { requestId } from './useChats';
import { WATCH_EVERY_CHOICES, WATCH_FOR_CHOICES, WATCH_HINT, watchLine } from './watch-text';

/**
 * "Keep watching" in the chat's header (#434): his switch for Ava to check again and again until something happens.
 * The eye is lit while a watch is on; its card says what she watches and lets him stop it. Only his click starts one.
 */

const READ_MS = 20_000;

export function WatchControl({ chatId, hasMessages }: { chatId: string; hasMessages: boolean }) {
  const [job, setJob] = useState<Job | null>(null);
  const [open, setOpen] = useState(false);
  const [lookFor, setLookFor] = useState('');
  const [every, setEvery] = useState<number>(15);
  const [hours, setHours] = useState<number>(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  // The chat shown now: a reply for a chat he has left is dropped, so its watch is never shown (or stopped) here
  const shown = useRef(chatId);
  shown.current = chatId;
  const read = useCallback(
    () =>
      callView(DESKTOP_JOB_ROUTES.watching, { chatId }, desktopJobWatchingReplySchema)
        .then(reply => {
          if (shown.current === chatId) setJob(reply.job);
        })
        // An older Ava Brain has no watches: the eye stays dark
        .catch(() => {
          if (shown.current === chatId) setJob(null);
        }),
    [chatId],
  );
  useEffect(() => {
    setJob(null);
    setOpen(false);
    if (!hasMessages) return;
    void read();
    const timer = setInterval(() => void read(), READ_MS);
    return () => clearInterval(timer);
  }, [chatId, hasMessages, read]);
  // The card closes on Escape or a click anywhere else
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', escape);
    };
  }, [open]);
  if (!hasMessages) return null;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await read();
      setOpen(false);
    } catch (problem) {
      setError((problem as Error).message || 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const start = () =>
    act(() =>
      callView(
        DESKTOP_JOB_ROUTES.watch,
        { requestId: requestId(), chatId, lookFor: lookFor.trim(), everyMinutes: every, forHours: hours },
        desktopJobReplySchema,
      ),
    );
  const stop = () =>
    act(() =>
      job
        ? callView(DESKTOP_JOB_ROUTES.command, { id: job.id, command: 'stop' }, desktopJobReplySchema)
        : Promise.resolve(),
    );
  const on = job !== null;
  return (
    <span className="chat-more" ref={ref}>
      <button
        type="button"
        className={`ghost icon chat-top-icon${on ? ' auto-on' : ''}`}
        aria-pressed={on}
        aria-expanded={open}
        aria-label={on ? 'Ava is watching' : 'Keep watching'}
        title={job ? watchLine(job, Date.now()) : 'Keep watching: Ava checks again until something happens'}
        onClick={() => setOpen(was => !was)}>
        <Icon icon={Eye} size={15} />
      </button>
      {open ? (
        <div className="card chat-keys chat-watch" role="dialog" aria-label="Keep watching">
          {job ? (
            <>
              <p role="status">{watchLine(job, Date.now())}</p>
              <div className="actions">
                <button type="button" disabled={busy} onClick={() => void stop()}>
                  Stop watching
                </button>
              </div>
            </>
          ) : (
            <form
              onSubmit={event => {
                event.preventDefault();
                if (lookFor.trim().length >= 3) void start();
              }}>
              <label>
                What should Ava watch for?
                <textarea
                  rows={2}
                  maxLength={300}
                  value={lookFor}
                  placeholder="e.g. the PR’s checks turn green"
                  onChange={event => setLookFor(event.target.value)}
                />
              </label>
              <p className="muted">{WATCH_HINT}</p>
              <div className="chat-watch-when">
                <select aria-label="How often" value={every} onChange={event => setEvery(Number(event.target.value))}>
                  {WATCH_EVERY_CHOICES.map(choice => (
                    <option key={choice.minutes} value={choice.minutes}>
                      {choice.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="For how long"
                  value={hours}
                  onChange={event => setHours(Number(event.target.value))}>
                  {WATCH_FOR_CHOICES.map(choice => (
                    <option key={choice.hours} value={choice.hours}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="actions">
                <button type="submit" disabled={busy || lookFor.trim().length < 3}>
                  Start watching
                </button>
              </div>
            </form>
          )}
          {error ? <p className="note note-error">{error}</p> : null}
        </div>
      ) : null}
    </span>
  );
}
