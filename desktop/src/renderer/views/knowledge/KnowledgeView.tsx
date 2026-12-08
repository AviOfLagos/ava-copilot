import { ArrowLeft, BookOpen } from 'lucide-react';
import { DESKTOP_KNOWLEDGE_ROUTES, desktopKnowledgeItemReplySchema, desktopKnowledgeListReplySchema } from '@protocol';
import type { DesktopKnowledgeEntry } from '@protocol';
import { useEffect, useState } from 'react';
import type { ViewProps } from '../registry';
import { Empty, Page, Status, useView } from '../ui';
import '../inbox/work.css';
import './knowledge.css';
import { freshness } from '../inbox/work-text';
import { askWords, kindLabel, kindsOf, safeUrl, shortDate, tidyTitle } from './knowledge-text';
import { SourcesPanel } from './SourcesPanel';
import { Icon } from '../../icons';

type Tab = 'ask' | 'saved' | 'sources';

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
 * the chat, who searches it), Saved (search, kinds, one item open). What Ava remembers about him is the Memory view's.
 */
export function KnowledgeView({ active, ask, go }: ViewProps) {
  const [tab, setTab] = useState<Tab>('saved');
  return (
    <Page>
      <header className="work-head">
        <h1>Knowledge base</h1>
        <p className="muted">
          Past chats, meeting notes, your notes, saved pages, and the files and links you add. What Ava remembers about
          you is in{' '}
          <button type="button" className="link" onClick={() => go('memory')}>
            Memory
          </button>
          .
        </p>
      </header>
      <div className="chips work-filters" role="tablist" aria-label="Knowledge base">
        {(
          [
            ['ask', 'Ask'],
            ['saved', 'Saved'],
            ['sources', 'Files and links'],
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
      {tab === 'sources' ? <SourcesPanel active={active} /> : null}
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
                <Empty icon={BookOpen} title={query ? `Nothing about “${query}”` : 'Nothing saved yet'}>
                  {query
                    ? 'Try another word. Ava searches chats, meeting notes, pages and files.'
                    : 'Finished chats and meeting notes are added on their own. In your browser, you can save any page here too.'}
                </Empty>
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
          <span className="work-title">{tidyTitle(item.title)}</span>
          {item.snippet ? <span className="work-meta muted work-clip">{item.snippet}</span> : null}
        </span>
        <span className="chip">{kindLabel(item.from)}</span>
        {item.date ? <span className="muted work-when">{shortDate(item.date)}</span> : null}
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
              <h1>{tidyTitle(item.title)}</h1>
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
                {item.path ? ` · ${item.path.replace(/^\/Users\/[^/]+/, '~')}` : ''}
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
