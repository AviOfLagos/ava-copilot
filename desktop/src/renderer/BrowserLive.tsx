import {
  DESKTOP_BROWSER_ROUTES,
  desktopBrowserCommandReplySchema,
  desktopBrowserLiveReplySchema,
  desktopBrowserWatchReplySchema,
} from '@protocol';
import type {
  DesktopBrowserCommand,
  DesktopBrowserEnded,
  DesktopBrowserLiveReply,
  DesktopBrowserTask,
} from '@protocol';
import { useEffect, useRef, useState } from 'react';
import {
  awayLine,
  endedLine,
  keepFrames,
  pictureChip,
  pictureOf,
  ranFor,
  readEvery,
  shownSteps,
  statusLine,
  WATCH_BEAT_MS,
  watchable,
} from './browser-live-text';
import { callView } from './views/ui';

/**
 * The chat's live browser card (docs/desktop-tasks-browser.md, part 1): while Ava uses his browser for this
 * conversation, the steps, the page and its picture, with Stop, Pause / Go on and Take over. Approval stays in the
 * browser's Ava panel, where the gate is: a task waiting for his click says so, with a button that shows it there.
 */
export function BrowserLive({
  chatId,
  working,
  onEnded,
}: {
  chatId: string;
  working: boolean;
  // The chat's ended tasks, for their cards in the chat's own flow
  onEnded?: (ended: DesktopBrowserEnded[]) => void;
}) {
  const [live, setLive] = useState<DesktopBrowserLiveReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<'idle' | 'opening' | 'opened'>('idle');
  const liveRef = useRef(live);
  liveRef.current = live;
  // A reply for a chat he has since left is dropped
  const chatRef = useRef(chatId);
  chatRef.current = chatId;
  // The larger pictures, kept here: Ava Brain sends each once
  const [frames, setFrames] = useState<Record<string, { frame: string; at: number }>>({});
  const framesRef = useRef(frames);
  framesRef.current = frames;
  // Cards on screen right now, by task id
  const [seen, setSeen] = useState<Record<string, boolean>>({});
  const watchingRef = useRef(false);
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const endedKey = useRef('');
  const take = (reply: DesktopBrowserLiveReply) => {
    setLive(reply);
    setFrames(kept => keepFrames(kept, reply.tasks));
    const key = (reply.ended ?? []).map(item => item.id).join(' ');
    if (key !== endedKey.current) {
      endedKey.current = key;
      endedRef.current?.(reply.ended ?? []);
    }
  };

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const reply = await callView(
          DESKTOP_BROWSER_ROUTES.live,
          {
            conversation: chatId,
            have: Object.fromEntries(Object.entries(framesRef.current).map(([id, kept]) => [id, kept.at])),
          },
          desktopBrowserLiveReplySchema,
        );
        if (!stopped) take(reply);
      } catch {
        // Ava Brain away or older than this window: the card just does not show
        if (!stopped) setLive(null);
      }
      if (!stopped) timer = setTimeout(() => void read(), readEvery(liveRef.current, working, watchingRef.current));
    };
    void read();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [chatId, working]);

  // Another chat: its pictures and cards are its own
  useEffect(() => {
    setLive(null);
    setFrames({});
    setSeen({});
    endedKey.current = '';
    endedRef.current?.([]);
  }, [chatId]);

  // The heartbeat (docs/agent-ui/spec.md §3.5): while the window shows, a running task's card is on screen and Ava
  // has control, the browser sends its picture about once a second. Anything else, and it stops by itself in 5 s
  const watched = (live?.tasks ?? []).filter(task => seen[task.id] && watchable(task)).map(task => task.id);
  const watchedKey = watched.join(' ');
  // A hidden window asks for nothing and reads slowly
  watchingRef.current = watched.length > 0 && document.visibilityState === 'visible';
  useEffect(() => {
    if (!watchedKey) return;
    const ids = watchedKey.split(' ');
    const beat = () => {
      if (document.visibilityState !== 'visible') return;
      for (const id of ids)
        void callView(DESKTOP_BROWSER_ROUTES.watch, { id }, desktopBrowserWatchReplySchema).catch(() => undefined);
    };
    beat();
    const timer = setInterval(beat, WATCH_BEAT_MS);
    return () => clearInterval(timer);
  }, [watchedKey]);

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
        {
          conversation: chatId,
          have: Object.fromEntries(Object.entries(framesRef.current).map(([task, kept]) => [task, kept.at])),
        },
        desktopBrowserLiveReplySchema,
      );
      if (chatRef.current === chatId) take(reply);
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
        <TaskCard
          key={task.id}
          task={task}
          kept={frames[task.id]}
          now={Date.now()}
          onCommand={commands => void command(task.id, commands)}
          onSeen={on => setSeen(current => (current[task.id] === on ? current : { ...current, [task.id]: on }))}
        />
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

/** The picture large, with the steps beside it. Esc or Close shuts it. */
function Expanded({
  picture,
  title,
  steps,
  onClose,
}: {
  picture: string;
  title: string;
  steps: string[];
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="browser-expanded" aria-label={`The page, large: ${title}`} onClose={onClose}>
      <div className="browser-expanded-body">
        <img src={picture} alt={`The page Ava is on: ${title}`} />
        <div className="browser-expanded-side">
          <strong>{title}</strong>
          {steps.length ? (
            <ol className="browser-live-steps" aria-label="Steps so far">
              {steps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          ) : null}
          <button type="button" className="ghost" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>
      </div>
    </dialog>
  );
}

/** A browser task that ended: its last picture and how it ended. Nothing here can start it again. */
export function BrowserEndedCard({ ended }: { ended: DesktopBrowserEnded }) {
  const [large, setLarge] = useState(false);
  const title = ended.site ?? 'your browser';
  return (
    <section className="card browser-live browser-ended" aria-label="A browser task that ended">
      <header className="browser-live-head">
        <span className="browser-live-dot ended" aria-hidden="true" />
        <strong>Used your browser</strong>
        <span className="muted">{endedLine(ended)}</span>
      </header>
      <p className="browser-live-task">{ended.task}</p>
      {ended.frame ? (
        <div className="browser-live-picture">
          <img src={ended.frame} alt={`The page as Ava left it: ${title}`} />
          <span className="browser-chip browser-chip-still">
            {ended.outcome === 'stopped' ? 'Stopped' : 'Finished'}
          </span>
          <button type="button" className="ghost small browser-expand" onClick={() => setLarge(true)}>
            Expand
          </button>
        </div>
      ) : null}
      {ended.site ? <div className="muted">{ended.site} · Brave on your Mac</div> : null}
      {large && ended.frame ? (
        <Expanded picture={ended.frame} title={title} steps={[]} onClose={() => setLarge(false)} />
      ) : null}
    </section>
  );
}

function TaskCard({
  task,
  kept,
  now,
  onCommand,
  onSeen,
}: {
  task: DesktopBrowserTask;
  kept: { frame: string; at: number } | undefined;
  now: number;
  onCommand: (commands: DesktopBrowserCommand[]) => void;
  onSeen: (on: boolean) => void;
}) {
  const [large, setLarge] = useState(false);
  const card = useRef<HTMLElement>(null);
  const seenRef = useRef(onSeen);
  seenRef.current = onSeen;
  // On screen or not: frames come only for a card he can see
  useEffect(() => {
    const node = card.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      seenRef.current(true);
      return () => seenRef.current(false);
    }
    const observer = new IntersectionObserver(entries => seenRef.current(entries.some(entry => entry.isIntersecting)));
    observer.observe(node);
    return () => {
      observer.disconnect();
      seenRef.current(false);
    };
  }, []);
  const picture = pictureOf(task, kept);
  const chip = pictureChip(task, kept, now);
  const progress = task.progress;
  const { steps, earlier } = shownSteps(task);
  const paused = progress?.status === 'paused';
  const waiting = progress?.status === 'waiting';
  return (
    <section ref={card} className="card browser-live" aria-label="Ava is using your browser">
      <header className="browser-live-head">
        <span className={`browser-live-dot${waiting ? ' held' : paused ? ' paused' : ''}`} aria-hidden="true" />
        <strong>Using your browser</strong>
        <span className="muted">{ranFor(task.startedAt, now)}</span>
      </header>
      <p className="browser-live-task">{task.task}</p>
      {progress?.page ? (
        <>
          {picture ? (
            <div className="browser-live-picture">
              <img src={picture} alt={`The page Ava is on: ${progress.page.title}`} />
              {chip ? <span className={`browser-chip browser-chip-${chip.tone}`}>{chip.words}</span> : null}
              <button type="button" className="ghost small browser-expand" onClick={() => setLarge(true)}>
                Expand
              </button>
            </div>
          ) : null}
          <div className="browser-live-page">
            <div>
              <div className="browser-live-title">{progress.page.title}</div>
              <div className="muted">{progress.page.site} · Brave on your Mac</div>
            </div>
          </div>
          {large && picture ? (
            <Expanded
              picture={picture}
              title={progress.page.title}
              steps={progress.steps}
              onClose={() => setLarge(false)}
            />
          ) : null}
        </>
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
