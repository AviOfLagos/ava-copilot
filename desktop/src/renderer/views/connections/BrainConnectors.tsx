import { DESKTOP_BRAIN_CONNECTORS_ROUTES, desktopBrainConnectorsReplySchema } from '@protocol';
import type { BrainConnector, BrainConnectorAuth, BrainConnectorChange, MirrorTool } from '@protocol';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { callView, Row, Section, Status, Toggle, useView } from '../ui';
import { AUTH_WORDS, BRAIN_SECTION, brainConfirmWords, brainConnectorHint, nextStep } from './brain-connectors-text';
import { connectorUrlProblem, POLICY_WORDS, toolHint } from './connections-text';

type Note = { tone: 'ok' | 'error'; text: string } | null;
type Asking = { change: BrainConnectorChange; words: string } | null;

/**
 * Ava's own connectors (docs/desktop-app.md §7.12): run by Ava Brain on this Mac, so Ava uses them with Chrome
 * closed. Tokens and sign-ins stay in Ava Brain; this window sees only whether one is saved. More access asks for a
 * second click.
 */
export function BrainConnectors({ active }: { active: boolean }) {
  const { loaded, reload } = useView(DESKTOP_BRAIN_CONNECTORS_ROUTES.list, desktopBrainConnectorsReplySchema, {
    active,
    everyMs: 4000,
  });
  const [note, setNote] = useState<Note>(null);
  const [asking, setAsking] = useState<Asking>(null);

  const send = async (change: BrainConnectorChange, confirmed: boolean, done?: string): Promise<boolean> => {
    setNote(null);
    try {
      await callView(DESKTOP_BRAIN_CONNECTORS_ROUTES.change, { change, confirmed }, desktopBrainConnectorsReplySchema);
      if (done) setNote({ tone: 'ok', text: done });
      return true;
    } catch (error) {
      setNote({ tone: 'error', text: (error as Error).message });
      return false;
    } finally {
      reload();
    }
  };
  const change = (connectors: BrainConnector[], next: BrainConnectorChange, done?: string) => {
    const words = brainConfirmWords(connectors, next);
    if (!words) return send(next, false, done);
    setAsking({ change: next, words });
    return Promise.resolve(false);
  };

  return (
    <Section
      title={BRAIN_SECTION}
      hint="Ava uses these on this Mac, with your browser closed. Your tokens and sign-ins stay in Ava, locked with a key in your Keychain.">
      {note ? <div className={`note note-${note.tone}`}>{note.text}</div> : null}
      {asking ? (
        <div className="note note-hold conn-ask" role="alertdialog" aria-label="Confirm more access">
          <span>{asking.words}</span>
          <span className="conn-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                const { change: next } = asking;
                setAsking(null);
                void send(next, true, 'Saved.');
              }}>
              Confirm
            </button>
            <button type="button" className="ghost" onClick={() => setAsking(null)}>
              Cancel
            </button>
          </span>
        </div>
      ) : null}
      <Status loaded={loaded}>{reply => <List connectors={reply.connectors} change={change} send={send} />}</Status>
    </Section>
  );
}

type ChangeFn = (connectors: BrainConnector[], next: BrainConnectorChange, done?: string) => Promise<boolean>;
type SendFn = (change: BrainConnectorChange, confirmed: boolean, done?: string) => Promise<boolean>;

function List({ connectors, change, send }: { connectors: BrainConnector[]; change: ChangeFn; send: SendFn }) {
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [authKind, setAuthKind] = useState<BrainConnectorAuth>('oauth');
  const problem = url.trim() ? connectorUrlProblem(url) : null;

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || !name.trim() || !url.trim()) return;
    const next: BrainConnectorChange = { kind: 'add', name: name.trim(), url: url.trim(), authKind };
    // Adding always asks for his second click, shown above the list; the form closes
    await change(connectors, next);
    setAdding(false);
    setName('');
    setUrl('');
  };

  return (
    <>
      {connectors.length ? null : <p className="muted conn-tools">None yet. Add a service’s MCP server below.</p>}
      {connectors.map(connector => (
        <div key={connector.id} className="conn-connector">
          <Row label={connector.name} hint={brainConnectorHint(connector)}>
            <NextStep connector={connector} send={send} />
            <button
              type="button"
              className="ghost"
              aria-expanded={open === connector.id}
              disabled={!connector.tools.length}
              onClick={() => setOpen(open === connector.id ? null : connector.id)}>
              Tools ({connector.tools.length})
            </button>
            <Toggle
              label={`${connector.name} on`}
              checked={connector.enabled}
              onChange={on => void change(connectors, { kind: 'enabled', id: connector.id, enabled: on })}
            />
          </Row>
          {open === connector.id ? (
            <div className="conn-tools">
              {connector.tools.map(tool => (
                <Row key={tool.tool} label={tool.title || tool.tool} hint={toolHint(tool)}>
                  <select
                    aria-label={`${tool.tool}: how it runs`}
                    value={tool.policy}
                    disabled={tool.state === 'missing' || !connector.enabled}
                    onChange={event =>
                      void change(connectors, {
                        kind: 'tool-policy',
                        id: connector.id,
                        tool: tool.tool,
                        hash: tool.hash,
                        policy: event.target.value as MirrorTool['policy'],
                      })
                    }>
                    {(['off', 'approve', 'read'] as const).map(policy => (
                      <option key={policy} value={policy}>
                        {POLICY_WORDS[policy]}
                      </option>
                    ))}
                  </select>
                </Row>
              ))}
              <span className="conn-actions">
                {connector.secretSaved ? (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void send({ kind: 'sign-out', id: connector.id }, false, 'Signed out.')}>
                    Sign out
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void send({ kind: 'remove', id: connector.id }, false, `${connector.name} removed.`)}>
                  Remove
                </button>
              </span>
            </div>
          ) : null}
        </div>
      ))}
      {adding ? (
        <form className="settings-form conn-add" onSubmit={event => void add(event)}>
          <label>
            Name
            <input value={name} placeholder="e.g. Company tools" onChange={event => setName(event.target.value)} />
          </label>
          <label>
            Address
            <input
              value={url}
              placeholder="https://…/mcp"
              aria-invalid={Boolean(problem)}
              onChange={event => setUrl(event.target.value)}
            />
          </label>
          <span className="muted conn-hint">{problem ?? 'The service’s MCP address, often ending in /mcp.'}</span>
          <label>
            Sign-in
            <select value={authKind} onChange={event => setAuthKind(event.target.value as BrainConnectorAuth)}>
              {(['oauth', 'token', 'none'] as const).map(kind => (
                <option key={kind} value={kind}>
                  {AUTH_WORDS[kind]}
                </option>
              ))}
            </select>
          </label>
          <span className="conn-actions">
            <button type="submit" className="primary" disabled={Boolean(problem) || !name.trim() || !url.trim()}>
              Add connector
            </button>
            <button type="button" className="ghost" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </span>
        </form>
      ) : (
        <div className="conn-actions">
          <button type="button" className="ghost" onClick={() => setAdding(true)}>
            Add a connector to Ava
          </button>
        </div>
      )}
    </>
  );
}

function NextStep({ connector, send }: { connector: BrainConnector; send: SendFn }) {
  const [token, setToken] = useState('');
  const step = nextStep(connector);
  if (step === 'sign-in') {
    return (
      <button
        type="button"
        className="primary"
        onClick={() =>
          void send(
            { kind: 'sign-in', id: connector.id },
            false,
            'Your browser opened the service’s sign-in page. Come back here when you are done.',
          )
        }>
        Sign in
      </button>
    );
  }
  if (step === 'token') {
    return (
      <form
        className="conn-actions"
        onSubmit={event => {
          event.preventDefault();
          if (!token.trim()) return;
          void send({ kind: 'token', id: connector.id, token: token.trim() }, false, 'Token saved.').then(saved => {
            if (saved) setToken('');
          });
        }}>
        <input
          type="password"
          autoComplete="off"
          aria-label={`${connector.name} token`}
          placeholder="Paste its token"
          value={token}
          onChange={event => setToken(event.target.value)}
        />
        <button type="submit" className="primary" disabled={!token.trim()}>
          Save
        </button>
      </form>
    );
  }
  if (step === 'reconnect') {
    return (
      <button type="button" className="ghost" onClick={() => void send({ kind: 'reconnect', id: connector.id }, false)}>
        Try again
      </button>
    );
  }
  return null;
}
