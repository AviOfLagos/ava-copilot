import { Users } from 'lucide-react';
import { DESKTOP_WORK_ROUTES, desktopPeopleReplySchema } from '@protocol';
import type { DesktopPerson } from '@protocol';
import { useEffect, useState } from 'react';
import type { ViewProps } from '../registry';
import { Empty, Page, Status, useView } from '../ui';
import '../inbox/work.css';
import { freshness } from '../inbox/work-text';

/**
 * People in the Ava window, as the extension's People page (docs/desktop-port.md §3): everyone Ava knows, from his
 * calls, invites, inbox and chats. Read here; names are added, merged and sorted in the browser.
 */
export function PeopleView({ active }: ViewProps) {
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  // A search is sent once he stops typing for a moment
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const { loaded } = useView(DESKTOP_WORK_ROUTES.peopleList, desktopPeopleReplySchema, {
    active,
    everyMs: 30_000,
    body: { query },
  });

  return (
    <Page>
      <header className="work-head">
        <h1>People</h1>
        <p className="muted">
          Everyone Ava knows, learned from your calls, invites, inbox and chats. It all stays on this Mac.
        </p>
      </header>
      <input
        type="search"
        className="work-search"
        placeholder="Find a person"
        aria-label="Find a person"
        value={typed}
        onChange={event => setTyped(event.target.value)}
      />
      <Status loaded={loaded}>
        {data => {
          const note = freshness(data, false);
          return (
            <>
              {note ? <div className="note note-wide">{note}</div> : null}
              {data.people.length === 0 ? (
                <Empty icon={Users} title={query ? `No one called “${query}”` : 'No people yet'}>
                  {query
                    ? 'Try a first name, or part of an email.'
                    : 'Ava meets them in your calls, invites and messages. Names she is not sure of wait in the Inbox under “Who’s who”: sort them there and they show up here.'}
                </Empty>
              ) : (
                <>
                  {data.total > data.people.length && !query ? (
                    <p className="muted">
                      {data.people.length} of {data.total}: find a person to see the rest.
                    </p>
                  ) : null}
                  <ul className="work-list" aria-label="People">
                    {data.people.map(person => (
                      <PersonRow
                        key={person.id}
                        person={person}
                        open={openId === person.id}
                        onToggle={() => setOpenId(openId === person.id ? null : person.id)}
                      />
                    ))}
                  </ul>
                </>
              )}
            </>
          );
        }}
      </Status>
    </Page>
  );
}

function PersonRow({ person, open, onToggle }: { person: DesktopPerson; open: boolean; onToggle: () => void }) {
  // Names he goes by; an address already listed below is not said twice
  const others = person.aliases.filter(
    alias => !person.contacts.some(contact => contact === alias || contact.endsWith(`: ${alias}`)),
  );
  return (
    <li>
      <button type="button" className="work-item" aria-expanded={open} onClick={onToggle}>
        <span className="work-avatar" aria-hidden>
          {initials(person.name)}
        </span>
        <span className="work-words">
          <span className="work-title">{person.name}</span>
          {person.about ? <span className="work-meta muted">{person.about.split('\n')[0]}</span> : null}
        </span>
        {person.lastSeen ? <span className="muted work-when">Seen {person.lastSeen}</span> : null}
      </button>
      {open ? (
        <div className="work-more" aria-label={`Names and addresses of ${person.name}`}>
          {/* The first line is on the row already */}
          {person.about.includes('\n') ? <p className="work-body">{person.about}</p> : null}
          {others.length ? (
            <p>
              <span className="muted">Also called </span>
              {others.join(', ')}
            </p>
          ) : null}
          {person.contacts.length ? (
            <ul className="work-contacts">
              {person.contacts.map(contact => (
                <li key={contact}>{contact}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** Up to two letters of a name, for its round badge. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '')).toUpperCase() || '?';
}
