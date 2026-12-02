import { DESKTOP_BROWSER_ROUTES, desktopBrowserCommandReplySchema, desktopBrowserLiveReplySchema } from '@protocol';
import type { DesktopBrowserCommand, DesktopBrowserLiveReply, DesktopBrowserTask } from '@protocol';
import { useEffect, useRef, useState } from 'react';
import { awayLine, ranFor, readEvery, shownSteps, statusLine } from './browser-live-text';
import { callView } from './views/ui';

/**
 * The chat's live browser card (docs/desktop-tasks-browser.md, part 1): while Ava uses his browser for this
 * conversation, the steps, the page and its picture, with Stop, Pause / Go on and Take over. Approval stays in the
 * browser's Ava panel, where the gate is: a task waiting for his click says so, with a button that shows it there.
 */
export function BrowserLive({ chatId, working }: { chatId: string; working: boolean }) {
  const [live, setLive] = useState<DesktopBrowserLiveReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<'idle' | 'opening' | 'opened'>('idle');
  const liveRef = useRef(live);
  liveRef.current = live;
  // A reply for a chat he has since left is dropped
  const chatRef = useRef(chatId);
  chatRef.current = chatId;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const reply = await callView(
          DESKTOP_BROWSER_ROUTES.live,
          { conversation: chatId },
          desktopBrowserLiveReplySchema,
        );
        if (!stopped) setLive(reply);
      } catch {
        // Ava Brain away or older than this window: the card just does not show
        if (!stopped) setLive(null);
      }
      if (!stopped) timer = setTimeout(() => void read(), readEvery(liveRef.current, working));
    };
    void read();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [chatId, working]);

  useEffect(() => {
    if (live?.connected) setOpening('idle');
  }, [live?.connected]);

  const command = async (id: string, commands: DesktopBrowserCommand[]) => {
    setError(null);
    try {
      for (const item of commands) {
        await callView(DESKTOP_BROWSER_ROUTES.command, { id, command: item }, desktopBrowserCommandReplySchema);
      }
      const reply = await callView(
        DESKTOP_BROWSER_ROUTES.live,
        { conversation: chatId },
        desktopBrowserLiveReplySchema,
      );
      if (chatRef.current === chatId) setLive(reply);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  const open = async () => {
    setOpening('opening');
    const reply = await window.ava.openBrowser();
    if (reply.ok) setOpening('opened');
    else {
      setOpening('idle');
      setError(reply.message ?? 'Brave did not open.');
    }
  };

  if (!live) return null;
  const away = awayLine(live);
  return (
    <>
      {live.tasks.map(task => (
        <TaskCard key={task.id} task={task} now={Date.now()} onCommand={commands => void command(task.id, commands)} />
      ))}
      {away ? (
        <div className="note note-hold browser-away" role="status">
          {opening === 'opened'
            ? 'Opening Brave… I carry on once it’s connected; ask again if I already answered.'
            : away}{' '}
          {opening !== 'opened' ? (
            <button type="button" className="primary" disabled={opening === 'opening'} onClick={() => void open()}>
              Open Brave
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? <div className="note note-error">{error}</div> : null}
    </>
  );
}

function TaskCard({
  task,
  now,
  onCommand,
}: {
  task: DesktopBrowserTask;
  now: number;
  onCommand: (commands: DesktopBrowserCommand[]) => void;
}) {
  const progress = task.progress;
  const { steps, earlier } = shownSteps(task);
  const paused = progress?.status === 'paused';
  const waiting = progress?.status === 'waiting';
  return (
    <section className="card browser-live" aria-label="Ava is using your browser">
      <header className="browser-live-head">
        <span className={`browser-live-dot${waiting ? ' held' : paused ? ' paused' : ''}`} aria-hidden="true" />
        <strong>Using your browser</strong>
        <span className="muted">{ranFor(task.startedAt, now)}</span>
      </header>
      <p className="browser-live-task">{task.task}</p>
      {progress?.page ? (
        <div className="browser-live-page">
          {progress.thumb ? <img src={progress.thumb} alt={`The page Ava is on: ${progress.page.title}`} /> : null}
          <div>
            <div className="browser-live-title">{progress.page.title}</div>
            <div className="muted">{progress.page.site}</div>
          </div>
        </div>
      ) : null}
      <p className={waiting ? 'note note-hold' : 'muted'} role="status">
        {statusLine(task)}
        {waiting ? (
          <>
            {' '}
            <button type="button" className="ghost" onClick={() => onCommand(['show'])}>
              Show in Brave
            </button>
          </>
        ) : null}
      </p>
      {steps.length ? (
        <ol className="browser-live-steps" aria-label="Steps so far">
          {earlier ? <li className="muted">{earlier} earlier steps</li> : null}
          {steps.map((step, index) => (
            <li key={`${earlier + index}`} className={index === steps.length - 1 ? 'current' : undefined}>
              {step}
            </li>
          ))}
        </ol>
      ) : null}
      {progress ? (
        <div className="browser-live-actions">
          {!waiting ? (
            <button type="button" className="ghost" onClick={() => onCommand([paused ? 'resume' : 'pause'])}>
              {paused ? 'Go on' : 'Pause'}
            </button>
          ) : null}
          <button
            type="button"
            className="ghost"
            title="Pause Ava and bring this page to the front in Brave"
            onClick={() => onCommand(paused ? ['show'] : ['pause', 'show'])}>
            Take over
          </button>
          <button type="button" className="ghost danger" onClick={() => onCommand(['stop'])}>
            Stop
          </button>
        </div>
      ) : (
        <div className="browser-live-actions">
          <button type="button" className="ghost danger" onClick={() => onCommand(['stop'])}>
            Stop
          </button>
        </div>
      )}
    </section>
  );
}
