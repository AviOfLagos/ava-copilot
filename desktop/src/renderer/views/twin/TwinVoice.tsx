import {
  DESKTOP_TWIN_ROUTES,
  TWIN_GROUPS,
  twinDraftReplySchema,
  twinFeedbackReplySchema,
  twinOkReplySchema,
  twinQuizAnswerReplySchema,
  twinQuizNextReplySchema,
  twinVoiceReplySchema,
} from '@protocol';
import type {
  TwinDraftReply,
  TwinPersonView,
  TwinQuizAnswerReply,
  TwinQuizNextReply,
  TwinQuizStats,
  TwinVoiceReply,
} from '@protocol';
import { useState } from 'react';
import { Status, callView, useView } from '../ui';
import {
  ago,
  basisLine,
  candidateLine,
  copiedLine,
  groupName,
  noDraftLine,
  quizLine,
  scopeName,
  sensitiveLine,
  versionLine,
} from './twin-text';
import { Armed, Oops, useAct, useFresh } from './twin-ui';

/**
 * How he writes, a draft to try, and the blind quiz. The style is read-only except for his own rules: the numbers
 * behind it come from his messages, and "Learn again" measures them afresh as a new version he can go back from.
 */
export function VoiceSection({
  active,
  mark,
  people,
  scope,
  setScope,
}: {
  active: boolean;
  // What the twin holds now: the style is read again when it changes
  mark: string;
  people: readonly TwinPersonView[];
  scope: string;
  setScope: (scope: string) => void;
}) {
  const { loaded, reload } = useView(DESKTOP_TWIN_ROUTES.voice, twinVoiceReplySchema, {
    active,
    everyMs: 20_000,
    body: { scope },
  });
  useFresh(mark, reload);
  const { busy, error, act } = useAct(reload);
  const [rule, setRule] = useState('');
  const addRule = async () => {
    const text = rule.trim();
    if (!text) return;
    const saved = await act(() => callView(DESKTOP_TWIN_ROUTES.addRule, { scope, text }, twinOkReplySchema));
    if (saved) setRule('');
  };
  // Someone picked from the People list who is not among the first people the picker holds
  const picked = scope.startsWith('person:') && !people.some(person => `person:${person.id}` === scope);

  return (
    <section className="ks" aria-label="How you write">
      <h2>How you write</h2>
      <div className="ks-add">
        <label className="muted" htmlFor="twin-scope">
          To
        </label>
        <select id="twin-scope" value={scope} onChange={event => setScope(event.target.value)}>
          <option value="all">Everyone</option>
          {TWIN_GROUPS.map(group => (
            <option key={group} value={`group:${group}`}>
              {groupName(group)}
            </option>
          ))}
          {picked ? <option value={scope}>{scopeName(scope, people)}</option> : null}
          {people
            .filter(person => person.mine > 0 && !person.never)
            .map(person => (
              <option key={person.id} value={`person:${person.id}`}>
                {person.name}
              </option>
            ))}
        </select>
      </div>
      <Oops>{error}</Oops>
      <Status loaded={loaded}>
        {data => (
          <>
            {data.card ? (
              <>
                <ul className="twin-says">
                  {data.card.sentences.map(sentence => (
                    <li key={sentence}>{sentence}</li>
                  ))}
                </ul>
                <p className="muted">{basisLine(data.card, data.scope)}</p>
              </>
            ) : (
              <p className="muted">Nothing learned here yet.</p>
            )}
            <Rules data={data} busy={busy} act={act} />
            <form
              className="ks-add"
              onSubmit={event => {
                event.preventDefault();
                void addRule();
              }}>
              <span className="ks-link">
                <input
                  className="work-search"
                  value={rule}
                  maxLength={300}
                  placeholder="A rule of your own, e.g. never say “kindly”"
                  aria-label={`A rule for ${scopeName(scope, people)}`}
                  onChange={event => setRule(event.target.value)}
                />
                <button type="submit" disabled={busy || !rule.trim()}>
                  Add rule
                </button>
              </span>
            </form>
            <Versions data={data} busy={busy} act={act} />
          </>
        )}
      </Status>
    </section>
  );
}

type Act = <T>(run: () => Promise<T>) => Promise<T | null>;

function Rules({ data, busy, act }: { data: TwinVoiceReply; busy: boolean; act: Act }) {
  if (!data.rules.length) return null;
  return (
    <ul className="work-list" aria-label="Your rules">
      {data.rules.map(rule => (
        <li key={rule.id} className="work-item">
          <span className="work-words">
            <span className="work-body">{rule.text}</span>
            {rule.scope === data.scope ? null : <span className="work-meta muted">For {scopeName(rule.scope)}</span>}
          </span>
          <span className="actions">
            <Armed
              label="Remove"
              disabled={busy}
              onConfirm={() =>
                void act(() => callView(DESKTOP_TWIN_ROUTES.removeRule, { id: rule.id }, twinOkReplySchema))
              }
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

function Versions({ data, busy, act }: { data: TwinVoiceReply; busy: boolean; act: Act }) {
  const now = Date.now();
  return (
    <details className="twin-how">
      <summary>Versions of your style ({data.versions.length})</summary>
      <ul className="work-list" aria-label="Style versions">
        {data.versions.map(version => (
          <li key={version.version} className="work-item">
            <span className="work-words">
              <span className="work-title">
                Version {version.version}
                {version.active ? ' · in use' : ''}
              </span>
              <span className="work-meta muted">
                {versionLine(
                  version,
                  data.stats.find(each => each.version === version.version),
                )}{' '}
                · {ago(version.builtAt, now)}
              </span>
            </span>
            {version.active ? null : (
              <span className="actions">
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() =>
                    void act(() =>
                      callView(DESKTOP_TWIN_ROUTES.activate, { version: version.version }, twinOkReplySchema),
                    )
                  }>
                  Use this one
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="ks-add">
        <button
          type="button"
          disabled={busy}
          onClick={() => void act(() => callView(DESKTOP_TWIN_ROUTES.rebuild, {}, twinOkReplySchema))}>
          Learn again from everything
        </button>
        <span className="muted">Makes a new version. The old ones stay, so you can go back.</span>
      </div>
    </details>
  );
}

/** A draft to try: what someone said, and what the twin would have him answer. Nothing here is sent anywhere. */
export function TrySection({ people }: { people: readonly TwinPersonView[] }) {
  const [person, setPerson] = useState('');
  const [incoming, setIncoming] = useState('');
  const [draft, setDraft] = useState<TwinDraftReply | null>(null);
  const { busy, error, act } = useAct(() => undefined);
  const known = people.filter(each => !each.never);

  const write = async () => {
    const reply = await act(() =>
      callView(
        DESKTOP_TWIN_ROUTES.draft,
        { ...(person ? { person: Number(person) } : {}), incoming: incoming.trim(), ask: '' },
        twinDraftReplySchema,
      ),
    );
    setDraft(reply);
  };

  return (
    <section className="ks" aria-label="Try it">
      <h2>Try it</h2>
      <p className="muted">Paste something a person sent you. Ava shows what you would answer. Nothing is sent.</p>
      <form
        className="twin-try"
        onSubmit={event => {
          event.preventDefault();
          void write();
        }}>
        <select aria-label="Who sent it" value={person} onChange={event => setPerson(event.target.value)}>
          <option value="">Anyone</option>
          {known.map(each => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </select>
        <textarea
          className="work-search"
          rows={2}
          value={incoming}
          maxLength={4000}
          placeholder="What they said"
          aria-label="What they said"
          onChange={event => setIncoming(event.target.value)}
        />
        <button type="submit" className="primary" disabled={busy || !incoming.trim()}>
          {busy ? 'Writing…' : 'What would I say?'}
        </button>
      </form>
      <Oops>{error}</Oops>
      {draft ? <DraftCard key={draft.id ?? 'none'} draft={draft} /> : null}
    </section>
  );
}

/**
 * The drafts for one moment, and what he can do with them: copy one to send himself, say "that's me", or type what
 * he would say instead. Nothing here sends anything. A copied draft that answers a message of theirs (`answers`)
 * stays open: when the chat is read again, the twin learns from what he really sent. `who` names the person in the
 * Copy buttons, where a page shows several cards.
 */
export function DraftCard({
  draft,
  copy = false,
  answers = false,
  who,
}: {
  draft: TwinDraftReply;
  copy?: boolean;
  answers?: boolean;
  who?: string;
}) {
  const [told, setTold] = useState<string | null>(null);
  const [own, setOwn] = useState('');
  const [gone, setGone] = useState(false);
  const { busy, error, act } = useAct(() => undefined);
  const tell = async (kind: 'used' | 'not_me', final?: string) => {
    if (draft.id === null) return;
    const reply = await act(() =>
      callView(
        DESKTOP_TWIN_ROUTES.feedback,
        { draftId: draft.id, kind, ...(final ? { final } : {}) },
        twinFeedbackReplySchema,
      ),
    );
    if (!reply) return;
    setTold(
      kind === 'used'
        ? 'Noted. It will lean that way again.'
        : reply.learned
          ? 'Learned. Next time it starts from your words.'
          : 'Noted.',
    );
    if (kind === 'not_me') setGone(true);
    setOwn('');
  };
  const take = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setTold(copiedLine(answers));
    } catch {
      setTold('It could not be copied. Select the words and copy them yourself.');
    }
  };
  const sensitive = sensitiveLine(draft.sensitive);

  return (
    <>
      <Oops>{error}</Oops>
      {told ? (
        <div className="note note-ok note-wide" role="status">
          {told}
        </div>
      ) : null}
      {gone ? null : (
        <>
          {sensitive ? <div className="note note-hold note-wide">{sensitive}</div> : null}
          {draft.candidates.length ? (
            <ul className="work-list" aria-label="Drafts">
              {draft.candidates.map(candidate => (
                <li key={`${candidate.predictor}:${candidate.text}`} className="work-item">
                  <span className="work-words">
                    <span className="work-body">{candidate.text}</span>
                    <span className="work-meta muted">{candidateLine(candidate, draft.generator)}</span>
                  </span>
                  <span className="actions">
                    {copy ? (
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={who ? `Copy this draft for ${who}` : undefined}
                        onClick={() => void take(candidate.text)}>
                        Copy
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ghost"
                      disabled={busy || draft.id === null}
                      onClick={() => void tell('used', candidate.text)}>
                      That’s me
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{noDraftLine(draft.reason)}</p>
          )}
          {draft.id !== null && draft.reason !== 'never_twin' ? (
            <form
              className="ks-add"
              onSubmit={event => {
                event.preventDefault();
                if (own.trim()) void tell('not_me', own.trim());
              }}>
              <span className="ks-link">
                <input
                  className="work-search"
                  value={own}
                  maxLength={4000}
                  placeholder="Not how you’d say it? Type what you would say"
                  aria-label="What you would say"
                  onChange={event => setOwn(event.target.value)}
                />
                <button type="submit" disabled={busy || !own.trim()}>
                  Teach it
                </button>
              </span>
            </form>
          ) : null}
          {draft.examples.length ? (
            <details className="twin-how">
              <summary>Your own replies it leaned on ({draft.examples.length})</summary>
              <ul>
                {draft.examples.map(example => (
                  <li key={`${example.incoming}:${example.reply}`}>
                    {example.incoming ? <span className="muted">“{example.incoming}” → </span> : null}
                    {example.reply}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </>
  );
}

/** The blind quiz: his real reply and the twin's, side by side, unlabelled. How often he picks wrong is the score. */
export function QuizSection({ stats, changed }: { stats: TwinQuizStats; changed: () => void }) {
  const [round, setRound] = useState<TwinQuizNextReply['round']>(null);
  const [result, setResult] = useState<(TwinQuizAnswerReply & { pick: 'first' | 'second' }) | null>(null);
  const [none, setNone] = useState(false);
  const [latest, setLatest] = useState<TwinQuizStats | null>(null);
  const { busy, error, act } = useAct(changed);

  const next = async () => {
    // A round left unpicked is skipped: it is not counted, and that reply is not asked about again
    const skip = round && !result ? { skip: round.id } : {};
    setResult(null);
    const reply = await act(() => callView(DESKTOP_TWIN_ROUTES.quizNext, skip, twinQuizNextReplySchema));
    if (!reply) return;
    setRound(reply.round);
    setNone(reply.round === null);
    setLatest(reply.stats);
  };
  const pick = async (which: 'first' | 'second') => {
    if (!round) return;
    const reply = await act(() =>
      callView(DESKTOP_TWIN_ROUTES.quizAnswer, { id: round.id, pick: which }, twinQuizAnswerReplySchema),
    );
    if (!reply) return;
    setResult({ ...reply, pick: which });
    setLatest(reply.stats);
  };
  const shown = latest ?? stats;

  return (
    <section className="ks" aria-label="Blind quiz">
      <h2>Can you tell it from you?</h2>
      <p className="muted">
        Ava shows a message you really got and two replies: yours, and the twin’s. Pick the one you wrote.{' '}
        {quizLine(shown)}
      </p>
      <Oops>{error}</Oops>
      {round ? (
        <div className="twin-quiz">
          <p className="twin-quote">
            <span className="muted">They said: </span>
            {round.incoming}
          </p>
          <div className="twin-pair">
            {(['first', 'second'] as const).map(which => {
              const mine = result ? result.real === round[which] : false;
              return (
                <button
                  key={which}
                  type="button"
                  className={`twin-choice${result ? (mine ? ' twin-real' : ' twin-fake') : ''}`}
                  disabled={busy || result !== null}
                  aria-pressed={result?.pick === which}
                  onClick={() => void pick(which)}>
                  <span className="work-body">{round[which]}</span>
                  {result ? (
                    <span className="work-meta muted">{mine ? 'You wrote this' : 'The twin wrote this'}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {result ? (
            <div className={`note note-wide ${result.correct ? 'note-ok' : 'note-hold'}`}>
              {result.correct ? 'You spotted yours.' : 'It fooled you: you picked the twin’s.'}
            </div>
          ) : null}
        </div>
      ) : null}
      {none ? (
        <p className="muted">
          Nothing fair to ask yet. It needs replies of yours it has not learned from; add another export, or come back
          after you have chatted more.
        </p>
      ) : null}
      <div className="ks-add">
        <button type="button" className={round && !result ? '' : 'primary'} disabled={busy} onClick={() => void next()}>
          {round ? (result ? 'Next round' : 'Skip this one') : 'Start a round'}
        </button>
      </div>
    </section>
  );
}
