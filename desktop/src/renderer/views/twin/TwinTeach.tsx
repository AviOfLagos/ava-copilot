import {
  DESKTOP_TWIN_ROUTES,
  TWIN_GROUPS,
  twinAddSourceReplySchema,
  twinOkReplySchema,
  twinOverviewReplySchema,
  twinPeopleReplySchema,
  twinPersonReplySchema,
} from '@protocol';
import type { TwinOverview, TwinPersonView, TwinQuestionView, TwinSourceView } from '@protocol';
import { useEffect, useState } from 'react';
import { Status, Toggle, callView, useView } from '../ui';
import { addedLine, groupName, neverLine, personLine, questionLine, sourceLine, whyLine } from './twin-text';
import { Armed, Oops, useAct, useFresh } from './twin-ui';

/**
 * Teaching the twin: the exports he adds (WhatsApp, Instagram, Messenger, Telegram, Contacts), each of which he can
 * remove, and the people it found in them. Where it is not sure two names are one person, it asks; it never guesses.
 */
export function TeachSection({ overview, changed }: { overview: TwinOverview; changed: () => void }) {
  const { busy, error, act } = useAct(changed);
  // Exports that could not tell which side of the chat is him: read again once he gave his name
  const [waiting, setWaiting] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [told, setTold] = useState<string | null>(null);
  const [chooseError, setChooseError] = useState<string | null>(null);

  const add = async (paths: string[]) => {
    const needName: string[] = [];
    const sum = { chats: 0, mine: 0, failed: [] as string[], questions: 0, read: 0 };
    await act(async () => {
      for (const path of paths) {
        const reply = await callView(DESKTOP_TWIN_ROUTES.addSource, { path }, twinAddSourceReplySchema);
        if (reply.needsName) {
          needName.push(path);
          continue;
        }
        sum.read += 1;
        for (const each of reply.imported) {
          sum.chats += each.conversations;
          sum.mine += each.mine;
        }
        sum.failed.push(...reply.failed.map(each => each.message));
        sum.questions = reply.questions;
      }
    });
    setWaiting(needName);
    setTold(sum.read ? addedLine(sum) : null);
  };
  const choose = async (kind: 'file' | 'folder') => {
    setChooseError(null);
    let paths: string[];
    try {
      paths = await window.ava.choosePaths(kind);
    } catch (failure) {
      setChooseError((failure as Error).message);
      return;
    }
    if (paths.length) await add(paths);
  };
  const giveName = async () => {
    const typed = name.trim();
    if (!typed) return;
    const saved = await act(() => callView(DESKTOP_TWIN_ROUTES.settings, { addName: typed }, twinOverviewReplySchema));
    if (!saved) return;
    setName('');
    await add(waiting);
  };
  const now = Date.now();

  return (
    <section className="ks" aria-label="Teach it">
      <h2>Teach it</h2>
      <p className="muted">
        Add an export of your chats. Ava reads only your side to learn your style, and the other side to know what you
        were answering.
      </p>
      <div className="ks-add">
        <button type="button" className="primary" disabled={busy} onClick={() => void choose('file')}>
          Add an export…
        </button>
        <button type="button" disabled={busy} onClick={() => void choose('folder')}>
          Add a folder of exports…
        </button>
        {busy ? <span className="muted">Reading…</span> : null}
      </div>
      <details className="twin-how">
        <summary>How do I get an export?</summary>
        <ul>
          <li>
            <strong>WhatsApp:</strong> open a chat, then More › Export chat › Without media. Send the file to this Mac.
          </li>
          <li>
            <strong>Instagram:</strong> Accounts Centre › Your information and permissions › Download your information.
            Choose Messages, and the JSON format.
          </li>
          <li>
            <strong>Messenger:</strong> the same place on Facebook: Download your information, Messages, JSON. Chats
            that are end-to-end encrypted are not in it. Get those from Messenger’s settings on the web: Privacy and
            safety › End-to-end encrypted chats › Message storage › Download secure storage data.
          </li>
          <li>
            <strong>Telegram:</strong> use Telegram Desktop (from telegram.org; the App Store app cannot export). Open a
            chat, then ⋯ › Export chat history. Untick the media and choose “Machine-readable JSON”. Add the folder it
            makes.
          </li>
          <li>
            <strong>Contacts:</strong> in the Contacts app, select everyone, then File › Export › Export vCard.
          </li>
        </ul>
      </details>
      {waiting.length ? (
        <form
          className="note note-hold note-wide twin-name"
          onSubmit={event => {
            event.preventDefault();
            void giveName();
          }}>
          <label htmlFor="twin-name">
            Ava could not tell which side of {waiting.length === 1 ? 'that chat' : 'those chats'} is you. What is your
            name there, as the app shows it on your messages?
          </label>
          <span className="twin-inline">
            <input
              id="twin-name"
              className="work-search"
              value={name}
              placeholder="Your name in that app"
              onChange={event => setName(event.target.value)}
            />
            <button type="submit" className="primary" disabled={busy || !name.trim()}>
              Read it again
            </button>
          </span>
        </form>
      ) : null}
      {told ? <div className="note note-ok note-wide">{told}</div> : null}
      <Oops>{error ?? chooseError}</Oops>
      {overview.sources.length ? (
        <ul className="work-list" aria-label="What it learned from">
          {overview.sources.map(source => (
            <SourceRow
              key={source.id}
              source={source}
              now={now}
              busy={busy}
              cloud={overview.settings.cloudDrafts && overview.writer === 'cloud'}
              act={act}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function SourceRow({
  source,
  now,
  busy,
  cloud,
  act,
}: {
  source: TwinSourceView;
  now: number;
  busy: boolean;
  // Whether the choice "your cloud model may see drafts from this" means anything now
  cloud: boolean;
  act: <T>(run: () => Promise<T>) => Promise<T | null>;
}) {
  return (
    <li className={`work-item ks-${source.status === 'failed' ? 'failed' : 'kept'}`}>
      <span className="work-words">
        <span className="work-body">{source.label}</span>
        <span className="work-meta muted">{sourceLine(source, now)}</span>
      </span>
      <span className="actions">
        {cloud ? (
          <span className="twin-cloud muted">
            Cloud model may use it
            <Toggle
              label={`Your cloud model may use ${source.label}`}
              checked={source.cloud}
              disabled={busy}
              onChange={allowed =>
                void act(() => callView(DESKTOP_TWIN_ROUTES.cloudSource, { id: source.id, allowed }, twinOkReplySchema))
              }
            />
          </span>
        ) : null}
        <Armed
          label="Remove"
          disabled={busy}
          onConfirm={() =>
            void act(() => callView(DESKTOP_TWIN_ROUTES.removeSource, { id: source.id }, twinOkReplySchema))
          }
        />
      </span>
    </li>
  );
}

const SHOWN = 6;

export function PeopleSection({
  active,
  mark,
  changed,
  showStyle,
}: {
  active: boolean;
  // What the twin holds now: the list is read again when it changes
  mark: string;
  changed: () => void;
  showStyle: (scope: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const { loaded, reload } = useView(DESKTOP_TWIN_ROUTES.people, twinPeopleReplySchema, {
    active,
    everyMs: 15_000,
    body: { query },
  });
  useFresh(mark, reload);
  const { busy, error, act } = useAct(() => {
    reload();
    changed();
  });
  // The questions and the search box stay while a search reloads the list under them: remembered from the last
  // answer, so the box keeps its focus as he types and a question does not blink
  const [known, setKnown] = useState(false);
  const [questions, setQuestions] = useState<TwinQuestionView[]>([]);
  const latest = loaded.state === 'ok' ? loaded.data : null;
  useEffect(() => {
    if (!latest) return;
    setQuestions(latest.questions);
    if (!query) setKnown(latest.total > 0);
  }, [latest, query]);

  return (
    <section className="ks" aria-label="People">
      <h2>People it knows</h2>
      <Oops>{error}</Oops>
      {questions.slice(0, 3).map(question => (
        <QuestionCard key={question.id} question={question} busy={busy} act={act} />
      ))}
      {questions.length > 3 ? <p className="muted">{questions.length - 3} more questions after these.</p> : null}
      {/* Outside what reloads with each search, so the box keeps its focus while he types */}
      {known || typed ? (
        <input
          type="search"
          className="work-search"
          placeholder="Find a person"
          aria-label="Find a person"
          value={typed}
          onChange={event => setTyped(event.target.value)}
        />
      ) : null}
      <Status loaded={loaded}>
        {data =>
          data.total === 0 && !query ? (
            <p className="muted">No one yet. People appear here as you add exports.</p>
          ) : (
            <>
              {data.people.length === 0 ? <p className="muted">No one called “{query}”.</p> : null}
              <ul className="work-list" aria-label="People">
                {(all || query ? data.people : data.people.slice(0, SHOWN)).map(person => (
                  <PersonRow key={person.id} person={person} busy={busy} act={act} showStyle={showStyle} />
                ))}
              </ul>
              {!all && !query && data.people.length > SHOWN ? (
                <button type="button" className="ghost twin-more" onClick={() => setAll(true)}>
                  Show more
                </button>
              ) : null}
              {(all || query) && data.total > data.people.length ? (
                <p className="muted">
                  Showing {data.people.length.toLocaleString('en')} of {data.total.toLocaleString('en')}. Search to find
                  the rest.
                </p>
              ) : null}
            </>
          )
        }
      </Status>
    </section>
  );
}

function QuestionCard({
  question,
  busy,
  act,
}: {
  question: TwinQuestionView;
  busy: boolean;
  act: <T>(run: () => Promise<T>) => Promise<T | null>;
}) {
  const answer = (answer: 'same' | 'different') =>
    void act(() => callView(DESKTOP_TWIN_ROUTES.answer, { id: question.id, answer }, twinOkReplySchema));
  return (
    <div className="note note-hold note-wide twin-question">
      <span className="work-words">
        <span>{questionLine(question)}</span>
        <span className="work-meta muted">{whyLine(question)}</span>
      </span>
      <span className="actions">
        <button type="button" className="primary" disabled={busy} onClick={() => answer('same')}>
          Same person
        </button>
        <button type="button" disabled={busy} onClick={() => answer('different')}>
          Different
        </button>
      </span>
    </div>
  );
}

function PersonRow({
  person,
  busy,
  act,
  showStyle,
}: {
  person: TwinPersonView;
  busy: boolean;
  act: <T>(run: () => Promise<T>) => Promise<T | null>;
  showStyle: (scope: string) => void;
}) {
  const set = (patch: { group?: string; never?: boolean }) =>
    void act(() => callView(DESKTOP_TWIN_ROUTES.setPerson, { id: person.id, ...patch }, twinPersonReplySchema));
  return (
    <li className="work-item">
      <span className="work-words">
        <span className="work-title">{person.name}</span>
        <span className="work-meta muted">
          {neverLine(person)}
          {personLine(person)}
        </span>
      </span>
      <span className="actions">
        <select
          aria-label={`Who ${person.name} is to you`}
          value={person.group}
          disabled={busy}
          onChange={event => set({ group: event.target.value })}>
          {TWIN_GROUPS.map(group => (
            <option key={group} value={group}>
              {groupName(group)}
            </option>
          ))}
        </select>
        {person.mine ? (
          <button type="button" className="ghost" onClick={() => showStyle(`person:${person.id}`)}>
            Style
          </button>
        ) : null}
        <button
          type="button"
          className="ghost"
          disabled={busy}
          aria-pressed={person.never}
          onClick={() => set({ never: !person.never })}>
          {person.never ? 'Allow drafts' : 'Never as me'}
        </button>
      </span>
    </li>
  );
}
