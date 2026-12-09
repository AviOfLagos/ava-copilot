import { ArrowRight } from 'lucide-react';
import { DESKTOP_CONNECTIONS_ROUTES, desktopConnectionsReplySchema } from '@protocol';
import { useEffect, useMemo, useState } from 'react';
import type { BrainView } from '../../../shared/ipc';
import { listViews } from '../registry';
import type { ViewProps } from '../registry';
import { Page, Section, useView } from '../ui';
import { ABOUT, BROWSER_ONLY, GO, SEARCH, SECTIONS, SHORTCUTS, TASKS, TOGETHER } from './help-content';
import { matchTasks, shownTask, workingLines } from './help-status';
import { appVersionLine, issueUrl } from './feedback';
import { Icon } from '../../icons';
import './help.css';

const EVERY_MS = 5_000;

/**
 * The extension's Help page in the app (docs/desktop-port.md §3, Help): what is working, "How do I…" in the
 * extension's words and order, and how the app, Ava Brain, WhatsApp and the browser fit together. Reads only.
 */
export function HelpView({ active, go }: ViewProps) {
  const [brain, setBrain] = useState<BrainView | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useEffect(() => {
    void window.ava
      .update()
      .then(view => setAppVersion(view.version))
      .catch(() => undefined);
  }, []);
  const version = appVersionLine(appVersion ?? 'unknown', brain?.state === 'on' ? brain.version : null);
  const [now, setNow] = useState(() => Date.now());
  const [query, setQuery] = useState('');
  const { loaded } = useView(DESKTOP_CONNECTIONS_ROUTES.read, desktopConnectionsReplySchema, {
    active,
    everyMs: 10_000,
  });

  useEffect(() => {
    if (!active) return;
    let live = true;
    const read = () =>
      void window.ava
        .brainStatus()
        .then(status => {
          if (live) setBrain(status);
        })
        .catch(() => undefined)
        .finally(() => live && setNow(Date.now()));
    read();
    const timer = setInterval(read, EVERY_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [active]);

  const connections = loaded.state === 'ok' ? loaded.data : null;
  const lines = workingLines(brain, connections, now);
  const registered = useMemo(() => new Set(listViews().map(view => view.id)), []);
  const tasks = matchTasks(
    TASKS.map(task => shownTask(task, registered)),
    query,
  );

  return (
    <Page>
      <h1 className="help-title">Help</h1>

      <Section title={SECTIONS.about}>
        <div className="help-prose">
          {ABOUT.map(text => (
            <p key={text}>{text}</p>
          ))}
        </div>
      </Section>

      <Section title={SECTIONS.working}>
        <ul className="help-working" aria-live="polite">
          {lines.map(line => (
            <li key={line.id} className="row-line">
              <span className={`chip chip-${line.tone}`}>
                <span className="dot" aria-hidden />
                {line.tone === 'ok' ? 'Ready' : line.tone === 'hold' ? 'Waiting for you' : 'Set up'}
              </span>
              <div className="row-words">
                <span className="row-label">{line.label}</span>
                <span className="row-hint">{line.detail}</span>
              </div>
              {line.view ? (
                <div className="row-control">
                  <button type="button" onClick={() => go(line.view!)} aria-label={`${GO}: ${line.label}`}>
                    {GO}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>

      <Section title={SECTIONS.tasks}>
        <label className="help-search">
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={SEARCH.label}
            aria-label={SEARCH.label}
          />
        </label>
        <ul className="help-tasks">
          {tasks.length === 0 ? <li className="empty-line">{SEARCH.none}</li> : null}
          {tasks.map(task => (
            <li key={task.id} className="row-line">
              <div className="row-words">
                <span className="row-label">{task.q}</span>
                <span className="row-hint">{task.where}</span>
              </div>
              {task.go ? (
                <div className="row-control">
                  <button type="button" className="ghost" onClick={() => go(task.go!)} aria-label={`${GO}: ${task.q}`}>
                    <Icon icon={ArrowRight} />
                  </button>
                </div>
              ) : task.browser ? (
                <span className="help-tag">Browser</span>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>

      <Section title={SECTIONS.together}>
        {TOGETHER.map(item => (
          <div key={item.title} className="row-line">
            <div className="row-words">
              <span className="row-label">{item.title}</span>
              <span className="row-hint">{item.body}</span>
            </div>
          </div>
        ))}
      </Section>

      <Section
        title={SECTIONS.browser}
        hint="The browser lets only Ava’s extension do these. The app shows how they are, and the panel does them.">
        {BROWSER_ONLY.map(item => (
          <div key={item.title} className="row-line">
            <div className="row-words">
              <span className="row-label">{item.title}</span>
              <span className="row-hint">{item.body}</span>
            </div>
          </div>
        ))}
      </Section>

      <Section
        title="Report a problem"
        hint="Something broken, or an idea? It becomes a GitHub issue that anyone can pick up and fix.">
        <div className="help-feedback">
          {/* The window opens no page itself: an https address goes to his default browser */}
          <button type="button" className="ghost" onClick={() => window.open(issueUrl('bug', { version }), '_blank')}>
            Report a problem
          </button>
          <button type="button" className="ghost" onClick={() => window.open(issueUrl('idea', { version }), '_blank')}>
            Suggest an idea
          </button>
        </div>
        <p className="muted">
          Opens GitHub in your browser with this app’s version filled in. Nothing is sent until you submit it there; you
          need a GitHub account.
        </p>
      </Section>

      <Section title={SECTIONS.keys}>
        {SHORTCUTS.map(item => (
          <div key={item.keys} className="row-line">
            <div className="row-words">
              <span className="row-label">{item.what}</span>
            </div>
            <div className="row-control">
              <kbd className="help-kbd">{item.keys}</kbd>
            </div>
          </div>
        ))}
      </Section>
    </Page>
  );
}
