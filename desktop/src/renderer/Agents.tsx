import type { DesktopAgent, DesktopAgentCommandRequest, DesktopAgentsView } from '@protocol';
import { useEffect, useState } from 'react';
import { clashText, STATE_TEXT, STATE_TONE, stale, teamShape, usd, waitingFirst, when } from './agents-text';

/**
 * The Agents screen (#38, docs/desktop-app.md D6), with the room the 400 px panel never had: what waits for him first,
 * the team as a structure (lead, who owns which area, who hands work to whom), and one agent open beside it with where
 * it stands, its memory, personality and voice. A new agent starts from his words (Ava drafts it in the chat); the
 * editor is the second step. The agents live in the extension: the picture here is what it last sent through Ava
 * Brain, and his clicks run there, with the same checks as the panel's buttons.
 */

type Click = Omit<DesktopAgentCommandRequest, 'requestId'>;

// A click neither waiting in Ava Brain nor answered this long after it was taken: Ava Brain restarted
const LOST_AFTER_MS = 15_000;

interface Props {
  view: DesktopAgentsView | null;
  now: number;
  onChanged: () => void;
  // His words for a new agent: sent to Ava in the chat, which drafts it
  onDescribe: (words: string) => void;
}

function Chip({ agent }: { agent: DesktopAgent }) {
  return (
    <span className={`chip chip-${STATE_TONE[agent.state]}`}>
      <span className="dot" aria-hidden />
      {STATE_TEXT[agent.state]}
    </span>
  );
}

function Memory({ title, memory }: { title: string; memory: DesktopAgent['memory'] }) {
  return (
    <div>
      <h4>
        {title} <span className="muted">· {memory.count}</span>
      </h4>
      {memory.recent.length ? (
        <ul className="plain">
          {memory.recent.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nothing yet.</p>
      )}
    </div>
  );
}

function Editor({
  agent,
  onSave,
  onClose,
}: {
  agent: DesktopAgent;
  onSave: (click: Click) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(agent.name);
  const [charter, setCharter] = useState(agent.charter ?? '');
  const [instructions, setInstructions] = useState(agent.instructions);
  const fields: NonNullable<Click['fields']> = {};
  if (name.trim() && name.trim() !== agent.name) fields.name = name.trim();
  if (charter.trim() !== (agent.charter ?? '')) fields.charter = charter.trim() || null;
  if (instructions.trim() && instructions.trim() !== agent.instructions) fields.instructions = instructions.trim();
  const changed = Object.keys(fields).length > 0;
  return (
    <form
      className="editor"
      onSubmit={event => {
        event.preventDefault();
        if (changed) onSave({ kind: 'edit', agentId: agent.id, fields });
      }}>
      <label>
        Name
        <input value={name} maxLength={60} onChange={event => setName(event.target.value)} />
      </label>
      <label>
        What it is for, in a line
        <input value={charter} maxLength={200} onChange={event => setCharter(event.target.value)} />
      </label>
      <label>
        Instructions
        <textarea
          value={instructions}
          rows={10}
          maxLength={4000}
          onChange={event => setInstructions(event.target.value)}
        />
      </label>
      <div className="actions">
        <button type="submit" className="primary" disabled={!changed}>
          Save
        </button>
        <button type="button" className="ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Detail({
  agent,
  teamMemory,
  now,
  busy,
  click,
}: {
  agent: DesktopAgent;
  teamMemory: DesktopAgent['memory'];
  now: number;
  busy: boolean;
  click: (command: Click) => void;
}) {
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [agent.id]);
  const draft = agent.state === 'draft';
  return (
    <article className="detail" aria-labelledby="agent-detail">
      <header>
        <span className="avatar" aria-hidden>
          {agent.avatar}
        </span>
        <div>
          <h3 id="agent-detail">{agent.name}</h3>
          <p className="muted">
            {agent.charter ?? 'No line on what it is for yet.'}
            {agent.workspace ? ` · ${agent.workspace}` : ''}
          </p>
        </div>
        <Chip agent={agent} />
      </header>

      {agent.waiting ? <div className="note note-hold">{waitingLine(agent)}</div> : null}
      {agent.pausedReason ? <div className="note">Paused: {agent.pausedReason}</div> : null}

      <dl className="facts">
        <dt>Last run</dt>
        <dd>
          {agent.lastRun
            ? `${agent.lastRun.status} ${when(agent.lastRun.at, now)} · ${usd(agent.lastRun.costUsd)}`
            : 'Never ran'}
          {agent.lastRun?.error ? <span className="muted"> · {agent.lastRun.error}</span> : null}
        </dd>
        <dt>Next run</dt>
        <dd>{agent.nextRunAt ? when(agent.nextRunAt, now) : `Wakes ${agent.wakesOn}`}</dd>
        <dt>Owns</dt>
        <dd>{agent.owns.length ? agent.owns.join(', ') : 'No area: Ava does not hand it work'}</dd>
        <dt>Spent today</dt>
        <dd>{usd(agent.spentTodayUsd)}</dd>
        <dt>Personality</dt>
        <dd>{agent.personality ? `${agent.personality.icon} ${agent.personality.name}` : 'Ava’s own'}</dd>
        <dt>Voice</dt>
        <dd>{agent.voice ?? 'The personality’s, or your voice settings'}</dd>
      </dl>

      <div className="actions">
        {draft ? null : agent.state === 'paused' ? (
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => click({ kind: 'resume', agentId: agent.id })}>
            Resume
          </button>
        ) : (
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => click({ kind: 'pause', agentId: agent.id })}>
            Pause
          </button>
        )}
        {draft ? null : (
          <button
            type="button"
            className="ghost"
            disabled={busy || agent.state === 'running' || agent.state === 'waiting'}
            onClick={() => click({ kind: 'run', agentId: agent.id })}>
            Run now
          </button>
        )}
        <button type="button" className="ghost" onClick={() => setEditing(on => !on)}>
          {editing ? 'Close the editor' : 'Edit'}
        </button>
      </div>

      {editing ? (
        <Editor
          agent={agent}
          onClose={() => setEditing(false)}
          onSave={command => {
            click(command);
            setEditing(false);
          }}
        />
      ) : (
        <details>
          <summary>Instructions</summary>
          <p className="instructions">{agent.instructions}</p>
        </details>
      )}

      <section className="memory" aria-label="Memory">
        <Memory title="Its own memory" memory={agent.memory} />
        <Memory title="Team memory" memory={teamMemory} />
      </section>
    </article>
  );
}

function waitingLine(agent: DesktopAgent): string {
  if (agent.state === 'draft') return 'A new agent: keep it to switch it on, or discard it.';
  if (agent.state === 'waiting') return `It ${agent.waiting}. Open its chat in the browser to answer.`;
  return 'A change waits: apply it or discard it.';
}

function WaitingCard({
  agent,
  busy,
  click,
  onOpen,
}: {
  agent: DesktopAgent;
  busy: boolean;
  click: (command: Click) => void;
  onOpen: () => void;
}) {
  const clash = agent.clash ? clashText(agent.clash) : null;
  const decides = agent.state === 'draft' || agent.changeWaiting;
  return (
    <article className="card card-hold">
      <header>
        <button type="button" className="link" onClick={onOpen}>
          <span aria-hidden>{agent.avatar}</span>&nbsp;<strong>{agent.name}</strong>
        </button>{' '}
        <span className="muted">· {waitingLine(agent)}</span>
      </header>
      {agent.request ? <p className="muted">You asked: “{agent.request}”</p> : null}
      {clash ? (
        <div className="note note-error">
          {clash.text}{' '}
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => click({ kind: 'drop_area', agentId: agent.id, area: agent.clash!.area })}>
            {clash.action}
          </button>
        </div>
      ) : null}
      {decides ? (
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={busy || Boolean(clash)}
            onClick={() =>
              click({ kind: 'confirm', agentId: agent.id, ...(agent.draftAt ? { draftAt: agent.draftAt } : {}) })
            }>
            {agent.state === 'draft' ? 'Keep it' : 'Apply'}
          </button>
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => click({ kind: 'discard', agentId: agent.id })}>
            Discard
          </button>
        </div>
      ) : null}
    </article>
  );
}

function Team({
  agents,
  selected,
  onOpen,
}: {
  agents: DesktopAgent[];
  selected: string | null;
  onOpen: (id: string) => void;
}) {
  const shape = teamShape(agents);
  const row = (agent: DesktopAgent) => (
    <li key={agent.id}>
      <button type="button" className="member" aria-pressed={selected === agent.id} onClick={() => onOpen(agent.id)}>
        <span className="avatar" aria-hidden>
          {agent.avatar}
        </span>
        <span className="who">
          <strong>{agent.name}</strong>
          <span className="muted">{agent.owns.length ? agent.owns.join(' · ') : 'no area'}</span>
        </span>
        <Chip agent={agent} />
      </button>
    </li>
  );
  if (!shape.leads.length && !shape.owners.length && !shape.others.length) {
    return <p className="muted">No agents yet. Describe one above, and Ava drafts it.</p>;
  }
  return (
    <div className="team">
      <p className="muted">Ava hands work to the agent that owns its area.</p>
      {shape.leads.length ? (
        <>
          <h4>Lead</h4>
          <ul className="members">{shape.leads.map(row)}</ul>
        </>
      ) : null}
      {shape.owners.length ? (
        <>
          <h4>Owns an area</h4>
          <ul className="members">{shape.owners.map(row)}</ul>
        </>
      ) : null}
      {shape.others.length ? (
        <>
          <h4>Works when woken</h4>
          <ul className="members">{shape.others.map(row)}</ul>
        </>
      ) : null}
      {shape.handoffs.length ? (
        <>
          <h4>Hand-offs</h4>
          <ul className="plain">
            {shape.handoffs.map((handoff, index) => (
              <li key={index}>
                {handoff.from} → {handoff.to} <span className="muted">({handoff.topic})</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

export function Agents({ view, now, onChanged, onDescribe }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const [words, setWords] = useState('');
  const [clicks, setClicks] = useState<string[]>([]);
  // When each click was taken, so one is only called lost after a read that should have seen it
  const [clickedAt] = useState(() => new Map<string, number>());
  const [error, setError] = useState<string | null>(null);

  // How his clicks went: an error says so, a success clears it
  useEffect(() => {
    if (!view) return;
    const ended = view.results.filter(result => clicks.includes(result.id));
    // Neither waiting nor answered: Ava Brain restarted and forgot it
    const lost = clicks.filter(
      id =>
        Date.now() - (clickedAt.get(id) ?? 0) > LOST_AFTER_MS &&
        !view.pending.includes(id) &&
        !view.results.some(result => result.id === id),
    );
    if (!ended.length && !lost.length) return;
    const failed = ended.find(result => !result.ok);
    setError(
      failed
        ? (failed.message ?? 'That did not work.')
        : lost.length
          ? 'Ava Brain restarted before the browser took that. Try again.'
          : null,
    );
    setClicks(current => current.filter(id => !ended.some(result => result.id === id) && !lost.includes(id)));
  }, [view, clicks, clickedAt]);

  const click = async (command: Click) => {
    setError(null);
    const result = await window.ava.agentCommand(command);
    if (!result.ok || !result.id) setError(result.message ?? 'Ava Brain did not take it.');
    else {
      clickedAt.set(result.id, Date.now());
      setClicks(current => [...current, result.id!]);
    }
    onChanged();
  };

  if (!view) {
    return (
      <main className="agents">
        <div className="note note-hold">Ava Brain is not answering, so the agents cannot be shown.</div>
      </main>
    );
  }
  const old = stale(view, now);
  const agents = view.snapshot?.agents ?? [];
  const open = agents.find(agent => agent.id === selected) ?? null;
  const busy = clicks.length > 0;

  return (
    <main className="agents">
      <header className="page-head">
        <h1>Agents</h1>
        <p className="page-lead">Helpers that do one job for you on their own, like checking a page every morning.</p>
      </header>
      {old ? (
        <div className="note note-browser">
          {view.brainHeld?.length
            ? 'Your browser is closed. Scheduled agents still run from Ava Brain, and Run now works; other changes wait for the browser.'
            : view.at
              ? `Your agents are kept by Ava in your browser. This is how they looked ${when(view.at, now)}; open your browser to change them.`
              : 'Your agents are kept by Ava in your browser. Open your browser and they show up here.'}
        </div>
      ) : null}
      {error ? <div className="note note-error">{error}</div> : null}

      <form
        className="describe"
        onSubmit={event => {
          event.preventDefault();
          if (!words.trim()) return;
          onDescribe(words);
          setWords('');
        }}>
        <label htmlFor="describe-agent">A new agent, in your words</label>
        <div className="row">
          <textarea
            id="describe-agent"
            rows={2}
            maxLength={2000}
            placeholder="Every weekday at 9, read my X mentions and tell me which need an answer"
            value={words}
            onChange={event => setWords(event.target.value)}
          />
          <button type="submit" className="primary" disabled={!words.trim()}>
            Ask Ava to draft it
          </button>
        </div>
        <p className="muted">Ava drafts it in the chat. It shows here to keep or discard; nothing runs before that.</p>
      </form>

      {waitingFirst(agents).length ? (
        <section aria-labelledby="agents-waiting">
          <h2 id="agents-waiting">Waiting for you</h2>
          {waitingFirst(agents).map(agent => (
            <WaitingCard
              key={agent.id}
              agent={agent}
              busy={busy || old}
              click={command => void click(command)}
              onOpen={() => setSelected(agent.id)}
            />
          ))}
        </section>
      ) : null}

      <div className="split">
        <section aria-labelledby="agents-team">
          <h2 id="agents-team">The team</h2>
          <Team agents={agents} selected={selected} onOpen={setSelected} />
        </section>
        <section aria-label="The agent">
          {open && view.snapshot ? (
            <Detail
              agent={open}
              teamMemory={view.snapshot.teamMemory}
              now={now}
              busy={busy || old}
              click={command => void click(command)}
            />
          ) : (
            <p className="muted pick">Pick an agent to see where it stands, its memory and its voice.</p>
          )}
        </section>
      </div>
    </main>
  );
}
