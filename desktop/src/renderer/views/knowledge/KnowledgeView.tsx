import { ArrowLeft } from 'lucide-react';
import {
  DESKTOP_KNOWLEDGE_ROUTES,
  desktopKnowledgeItemReplySchema,
  desktopKnowledgeListReplySchema,
  desktopMemoryReplySchema,
} from '@protocol';
import type { DesktopKnowledgeEntry, DesktopMemoryNote } from '@protocol';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { ViewProps } from '../registry';
import { Page, Status, callView, useView } from '../ui';
import '../inbox/work.css';
import './knowledge.css';
import { ago, freshness } from '../inbox/work-text';
import { askWords, kindLabel, kindsOf, safeUrl } from './knowledge-text';
import { Icon } from '../../icons';

type Tab = 'ask' | 'saved' | 'remembered';
const okReply = z.object({ ok: z.literal(true) });

/** Waits a moment after the last key before searching. */
function useSettled(value: string, ms = 250): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value.trim()), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * The knowledge base in the Ava window, as the extension's (docs/desktop-port.md §3): Ask (a question goes to Ava in
 * the chat, who searches it), Saved (search, kinds, one item open) and Remembered (the notes Ava keeps about him).
 */
export function KnowledgeView({ active, ask }: ViewProps) {
  const [tab, setTab] = useState<Tab>('saved');
  return (
    <Page>
      <header className="work-head">
        <h1>Knowledge base</h1>
        <p className="muted">
          Past chats, meeting notes, your notes and saved pages, and what Ava remembers about you.
        </p>
      </header>
      <div className="chips work-filters" role="tablist" aria-label="Knowledge base">
        {(
          [
            ['ask', 'Ask'],
            ['saved', 'Saved'],
            ['remembered', 'Remembered'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? 'chip chip-on' : 'chip'}
            onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'ask' ? <AskTab ask={ask} /> : null}
      {tab === 'saved' ? <SavedTab active={active} /> : null}
      {tab === 'remembered' ? <RememberedTab active={active} /> : null}
    </Page>
  );
}

function AskTab({ ask }: { ask: (words: string) => void }) {
  const [question, setQuestion] = useState('');
  return (
    <form
      className="work-ask"
      onSubmit={event => {
        event.preventDefault();
        if (question.trim()) ask(askWords(question));
      }}>
      <input
        type="search"
        className="work-search"
        placeholder="Ask about past meetings, chats and saved pages"
        aria-label="Ask about past meetings, chats and saved pages"
        value={question}
        onChange={event => setQuestion(event.target.value)}
      />
      <button type="submit" className="primary" disabled={!question.trim()}>
        Ask
      </button>
      <p className="muted">Ava answers in the chat, from your knowledge base, and says where each answer came from.</p>
    </form>
  );
}

function SavedTab({ active }: { active: boolean }) {
  const [typed, setTyped] = useState('');
  const query = useSettled(typed);
  const [from, setFrom] = useState<string | undefined>(undefined);
  const [openId, setOpenId] = useState<string | null>(null);
  const { loaded } = useView(DESKTOP_KNOWLEDGE_ROUTES.list, desktopKnowledgeListReplySchema, {
    active,
    everyMs: 30_000,
    body: { query, ...(from ? { from } : {}) },
  });
  if (openId) return <ItemDetail id={openId} onBack={() => setOpenId(null)} />;
  return (
    <>
      <input
        type="search"
        className="work-search"
        placeholder="Search your knowledge base"
        aria-label="Search your knowledge base"
        value={typed}
        onChange={event => setTyped(event.target.value)}
      />
      <Status loaded={loaded}>
        {data => {
          const note = freshness(data, false);
          return (
            <>
              {note ? <div className="note note-wide">{note}</div> : null}
              <div className="chips work-filters" role="group" aria-label="Kind">
                <button
                  type="button"
                  className={!from ? 'chip chip-on' : 'chip'}
                  aria-pressed={!from}
                  onClick={() => setFrom(undefined)}>
                  All {data.total}
                </button>
                {kindsOf(data.counts).map(kind => (
                  <button
                    key={kind.from}
                    type="button"
                    className={from === kind.from ? 'chip chip-on' : 'chip'}
                    aria-pressed={from === kind.from}
                    onClick={() => setFrom(kind.from)}>
                    {kind.label} {kind.count}
                  </button>
                ))}
              </div>
              {data.items.length === 0 ? (
                <div className="empty-line">
                  {query
                    ? `Nothing about “${query}” in your knowledge base.`
                    : 'Nothing here yet. Finished chats and meeting notes are added on their own, and you can save any page from the browser.'}
                </div>
              ) : (
                <>
                  {data.matched > data.items.length ? (
                    <p className="muted">
                      {data.items.length} of {data.matched}: search to narrow it.
                    </p>
                  ) : null}
                  <ul className="work-list" aria-label="Saved">
                    {data.items.map(item => (
                      <EntryRow key={item.id} item={item} onOpen={() => setOpenId(item.id)} />
                    ))}
                  </ul>
                </>
              )}
            </>
          );
        }}
      </Status>
    </>
  );
}

function EntryRow({ item, onOpen }: { item: DesktopKnowledgeEntry; onOpen: () => void }) {
  return (
    <li>
      <button type="button" className="work-item" onClick={onOpen}>
        <span className="work-words">
          <span className="work-title">{item.title}</span>
          {item.snippet ? <span className="work-meta muted work-clip">{item.snippet}</span> : null}
        </span>
        <span className="chip">{kindLabel(item.from)}</span>
        {item.date ? <span className="muted work-when">{item.date}</span> : null}
      </button>
    </li>
  );
}

function ItemDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { loaded } = useView(DESKTOP_KNOWLEDGE_ROUTES.item, desktopKnowledgeItemReplySchema, { body: { id } });
  return (
    <article className="work-detail">
      <button type="button" className="ghost" onClick={onBack}>
        <Icon icon={ArrowLeft} size={14} />
        Back
      </button>
      <Status loaded={loaded}>
        {({ item }) => {
          const url = safeUrl(item.url);
          return (
            <>
              <h1>{item.title}</h1>
              <p className="muted">
                {kindLabel(item.from)}
                {item.date ? ` · ${item.date}` : ''}
                {url ? (
                  <>
                    {' · '}
                    <a href={url} target="_blank" rel="noreferrer noopener">
                      {new URL(url).host}
                    </a>
                  </>
                ) : null}
              </p>
              {/* Saved words from pages, meetings and others: shown as text, never as markup */}
              <p className="work-body">{item.text || 'No text was kept for this item.'}</p>
            </>
          );
        }}
      </Status>
    </article>
  );
}

function RememberedTab({ active }: { active: boolean }) {
  const [typed, setTyped] = useState('');
  const query = useSettled(typed);
  const [asking, setAsking] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { loaded, reload } = useView(DESKTOP_KNOWLEDGE_ROUTES.memory, desktopMemoryReplySchema, {
    active,
    everyMs: 30_000,
    body: { query },
  });
  const forget = async (note: DesktopMemoryNote) => {
    setError(null);
    try {
      await callView(DESKTOP_KNOWLEDGE_ROUTES.forget, { id: note.id }, okReply);
    } catch (failure) {
      setError((failure as Error).message);
    }
    setAsking(null);
    reload();
  };
  const now = Date.now();
  return (
    <>
      <p className="muted">
        What you told Ava to keep, or she kept from a chat. She looks here before saying she does not know something
        about you.
      </p>
      <input
        type="search"
        className="work-search"
        placeholder="Search what Ava remembers"
        aria-label="Search what Ava remembers"
        value={typed}
        onChange={event => setTyped(event.target.value)}
      />
      {error ? <div className="note note-error note-wide">{error}</div> : null}
      <Status loaded={loaded}>
        {data =>
          data.notes.length === 0 ? (
            <div className="empty-line">
              {query ? `Nothing about “${query}”.` : 'Nothing yet. Say “remember that…” in the chat.'}
            </div>
          ) : (
            <ul className="work-list" aria-label="Remembered">
              {data.notes.map(note => (
                <li key={note.id} className="work-item">
                  <span className="work-words">
                    <span className="work-body">{note.text}</span>
                    <span className="work-meta muted">
                      {ago(note.at, now)}
                      {note.tainted ? ' · kept while reading pages or messages' : ''}
                    </span>
                  </span>
                  {asking === note.id ? (
                    <span className="actions">
                      <button type="button" className="primary" onClick={() => void forget(note)}>
                        Forget it
                      </button>
                      <button type="button" className="ghost" onClick={() => setAsking(null)}>
                        Keep
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="ghost"
                      aria-label={`Forget “${note.text.slice(0, 60)}”`}
                      onClick={() => setAsking(note.id)}>
                      Forget
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </Status>
    </>
  );
}
