import { ArrowLeft } from 'lucide-react';
import {
  DESKTOP_AGENT_DM_ROUTES,
  agentDmReadReplySchema,
  agentDmSendReplySchema,
  agentDmThreadReplySchema,
} from '@protocol';
import type { AgentDmThread } from '@protocol';
import { useEffect, useRef, useState } from 'react';
import { callView, Status, useView } from '../ui';
import { Icon } from '../../icons';
import { ago } from './work-text';
import { composerHint, fromLabel, previewLine, stateLabel } from './team-text';

/**
 * The team in the Inbox (#47, docs/team-plan.md §1): each agent's DM. He writes to an agent here like a DM; Ava's
 * hand-overs and the agent's answers are in the same thread, each labelled with who wrote it.
 */

export function TeamList({
  threads,
  now,
  onOpen,
}: {
  threads: readonly AgentDmThread[];
  now: number;
  onOpen: (agentId: string) => void;
}) {
  if (!threads.length) return null;
  return (
    <section className="team" aria-label="Your agents">
      <h2 className="team-head">Team</h2>
      <ul className="work-list">
        {threads.map(thread => {
          const state = stateLabel(thread.state);
          return (
            <li key={thread.agentId}>
              <button
                type="button"
                className={thread.unread ? 'work-item work-unread' : 'work-item'}
                onClick={() => onOpen(thread.agentId)}>
                <span className="team-avatar" aria-hidden>
                  {thread.avatar || thread.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="work-words">
                  <span className="work-title">{thread.name}</span>
                  <span className="work-meta muted">
                    {previewLine(thread)}
                    {thread.last ? ` · ${ago(thread.last.at, now)}` : ''}
                  </span>
                </span>
                {state ? <span className="chip chip-muted">{state}</span> : null}
                {thread.unread ? (
                  <span className="chip chip-on" aria-label={`${thread.unread} unread`}>
                    {thread.unread}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AgentDm({ agentId, onBack }: { agentId: string; onBack: () => void }) {
  const { loaded, reload } = useView(DESKTOP_AGENT_DM_ROUTES.thread, agentDmThreadReplySchema, {
    body: { agentId },
    everyMs: 3000,
  });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement | null>(null);
  const count = loaded.state === 'ok' ? loaded.data.messages.length : 0;
  const unread = loaded.state === 'ok' ? loaded.data.thread.unread : 0;

  // Opening the thread reads it; a new answer while it is open is read too
  useEffect(() => {
    if (!unread) return;
    void callView(DESKTOP_AGENT_DM_ROUTES.read, { agentId }, agentDmReadReplySchema).catch(() => {});
  }, [agentId, unread]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [count]);

  const send = async () => {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true);
    setError(null);
    try {
      await callView(DESKTOP_AGENT_DM_ROUTES.send, { agentId, text: words }, agentDmSendReplySchema);
      setText('');
    } catch (failure) {
      setError((failure as Error).message);
    }
    setSending(false);
    reload();
  };

  const now = Date.now();
  return (
    <article className="work-detail team-dm">
      <button type="button" className="ghost" onClick={onBack}>
        <Icon icon={ArrowLeft} size={14} />
        Back
      </button>
      <Status loaded={loaded}>
        {({ thread, messages }) => {
          const state = stateLabel(thread.state);
          return (
            <>
              <h1>{thread.name}</h1>
              <p className="muted">
                Your DM with {thread.name}. Its answers are spoken only when it is its turn.
                {state ? ` · ${state}` : ''}
              </p>
              {messages.length === 0 ? (
                <p className="muted">Nothing here yet. Write below, or say “{thread.name}, …” to Ava.</p>
              ) : (
                <ol className="team-messages" aria-label={`Messages with ${thread.name}`}>
                  {messages.map(message => (
                    <li key={message.id} className={`team-message team-from-${message.from}`}>
                      <span className="team-label muted">
                        {fromLabel(message, thread.name)} · {ago(message.at, now)}
                      </span>
                      {/* An agent's words may carry a page's: shown as text, never as markup */}
                      <span className="work-body">{message.text}</span>
                    </li>
                  ))}
                </ol>
              )}
              <div ref={end} />
              {error ? <div className="note note-error note-wide">{error}</div> : null}
              <form
                className="team-composer"
                onSubmit={event => {
                  event.preventDefault();
                  void send();
                }}>
                <textarea
                  aria-label={`Message to ${thread.name}`}
                  placeholder={composerHint(thread)}
                  value={text}
                  disabled={thread.state === 'paused'}
                  rows={2}
                  maxLength={4000}
                  onChange={event => setText(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                />
                <button
                  type="submit"
                  className="primary"
                  disabled={!text.trim() || sending || thread.state === 'paused'}>
                  Send
                </button>
              </form>
            </>
          );
        }}
      </Status>
    </article>
  );
}
