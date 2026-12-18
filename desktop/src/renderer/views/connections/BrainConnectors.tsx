import {
  BRAIN_CONNECTOR_SUGGESTIONS,
  DESKTOP_BRAIN_CONNECTORS_ROUTES,
  desktopBrainConnectorsReplySchema,
} from '@protocol';
import type {
  BrainConnector,
  BrainConnectorAuth,
  BrainConnectorChange,
  BrainConnectorTool,
  BrainConnectorTransport,
  MirrorTool,
} from '@protocol';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { callView, Row, Section, Status, Toggle, useView } from '../ui';
import {
  argsOf,
  asksWhy,
  AUTH_WORDS,
  BRAIN_SECTION,
  brainConfirmWords,
  brainConnectorHint,
  callLine,
  canRunAlone,
  nextStep,
  STDIO_AUTH_WORDS,
} from './brain-connectors-text';
import { connectorUrlProblem, POLICY_WORDS, toolHint } from './connections-text';

type Note = { tone: 'ok' | 'error'; text: string } | null;
type Asking = { change: BrainConnectorChange; words: string; after?: () => void } | null;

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
  // `after` runs once the change is saved, also when it waited for his second click
  const change = async (
    connectors: BrainConnector[],
    next: BrainConnectorChange,
    done?: string,
    after?: () => void,
  ) => {
    const words = brainConfirmWords(connectors, next);
    if (!words) {
      const saved = await send(next, false, done);
      if (saved) after?.();
      return saved;
    }
    setAsking({ change: next, words, after });
    return false;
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
                const { change: next, after } = asking;
                setAsking(null);
                void send(next, true, 'Saved.').then(saved => {
                  if (saved) after?.();
                });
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

type ChangeFn = (
  connectors: BrainConnector[],
  next: BrainConnectorChange,
  done?: string,
  after?: () => void,
) => Promise<boolean>;
type SendFn = (change: BrainConnectorChange, confirmed: boolean, done?: string) => Promise<boolean>;

function List({ connectors, change, send }: { connectors: BrainConnector[]; change: ChangeFn; send: SendFn }) {
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState<BrainConnectorTransport>('http');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [headerName, setHeaderName] = useState('');
  const [authKind, setAuthKind] = useState<BrainConnectorAuth>('oauth');
  const stdio = transport === 'stdio';
  const problem = !stdio && url.trim() ? connectorUrlProblem(url) : null;
  const ready = Boolean(name.trim()) && (stdio ? Boolean(command.trim()) : Boolean(url.trim()) && !problem);
  const needsHeader = !stdio && authKind === 'header' && !headerName.trim();
  // Suggestions he has not added yet
  const suggestions = BRAIN_CONNECTOR_SUGGESTIONS.filter(
    item => !connectors.some(connector => connector.url.replace(/\/$/, '') === item.url),
  );

  const reset = () => {
    setAdding(false);
    setName('');
    setUrl('');
    setCommand('');
    setArgs('');
    setHeaderName('');
    setTransport('http');
    setAuthKind('oauth');
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || needsHeader) return;
    const next: BrainConnectorChange = stdio
      ? {
          kind: 'add',
          name: name.trim(),
          transport: 'stdio',
          authKind,
          command: { command: command.trim(), args: argsOf(args) },
          ...(authKind === 'token' && headerName.trim() ? { headerName: headerName.trim() } : {}),
        }
      : {
          kind: 'add',
          name: name.trim(),
          url: url.trim(),
          authKind,
          ...(authKind === 'header' ? { headerName: headerName.trim() } : {}),
        };
    // Adding always asks for his second click, shown above the list; the form stays until it is saved
    await change(connectors, next, undefined, reset);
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
              onClick={() => setOpen(open === connector.id ? null : connector.id)}>
              {open === connector.id ? 'Close' : `Open (${connector.tools.length} tools)`}
            </button>
            <Toggle
              label={`${connector.name} on`}
              checked={connector.enabled}
              onChange={on => void change(connectors, { kind: 'enabled', id: connector.id, enabled: on })}
            />
          </Row>
          {open === connector.id ? (
            <ConnectorDetail connector={connector} connectors={connectors} change={change} send={send} />
          ) : null}
        </div>
      ))}
      {adding ? (
        <form className="settings-form conn-add" onSubmit={event => void add(event)}>
          <label>
            Name
            <input value={name} placeholder="e.g. NexMail" onChange={event => setName(event.target.value)} />
          </label>
          <label>
            Where it runs
            <select
              value={transport}
              onChange={event => {
                const next = event.target.value as BrainConnectorTransport;
                setTransport(next);
                setAuthKind(next === 'stdio' ? 'none' : 'oauth');
                setHeaderName('');
              }}>
              <option value="http">A web address (hosted apps)</option>
              <option value="stdio">A program on this Mac</option>
            </select>
          </label>
          {stdio ? (
            <>
              <label>
                Program
                <input value={command} placeholder="e.g. npx" onChange={event => setCommand(event.target.value)} />
              </label>
              <label>
                Arguments, one per line
                <textarea
                  rows={3}
                  value={args}
                  placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/Users/you/notes'}
                  onChange={event => setArgs(event.target.value)}
                />
              </label>
              <span className="muted conn-hint">
                It runs inside Ava’s file fence: it cannot read your keys, logins or Ava’s own files.
              </span>
            </>
          ) : (
            <>
              <label>
                Address
                <input
                  value={url}
                  placeholder="https://…/mcp"
                  aria-invalid={Boolean(problem)}
                  onChange={event => setUrl(event.target.value)}
                />
              </label>
              <span className="muted conn-hint">
                {problem ?? 'The service’s MCP address, often ending in /mcp. Older servers ending in /sse work too.'}
              </span>
            </>
          )}
          <label>
            Sign-in
            <select
              value={authKind}
              onChange={event => {
                setAuthKind(event.target.value as BrainConnectorAuth);
                setHeaderName('');
              }}>
              {stdio
                ? (['none', 'token'] as const).map(kind => (
                    <option key={kind} value={kind}>
                      {STDIO_AUTH_WORDS[kind]}
                    </option>
                  ))
                : (['oauth', 'token', 'header', 'none'] as const).map(kind => (
                    <option key={kind} value={kind}>
                      {AUTH_WORDS[kind]}
                    </option>
                  ))}
            </select>
          </label>
          {(!stdio && authKind === 'header') || (stdio && authKind === 'token') ? (
            <label>
              {stdio ? 'Variable it reads the key from' : 'Header name'}
              <input
                value={headerName}
                placeholder={stdio ? 'MCP_TOKEN' : 'X-API-Key'}
                onChange={event => setHeaderName(event.target.value)}
              />
            </label>
          ) : null}
          <span className="muted conn-hint">
            You paste the key after adding it. Ava keeps it locked in your Keychain.
          </span>
          <span className="conn-actions">
            <button type="submit" className="primary" disabled={!ready || needsHeader}>
              Add connector
            </button>
            <button type="button" className="ghost" onClick={reset}>
              Cancel
            </button>
          </span>
        </form>
      ) : (
        <div className="conn-actions">
          {suggestions.map(item => (
            <button
              key={item.url}
              type="button"
              className="ghost"
              title={item.hint}
              onClick={() => {
                setAdding(true);
                setTransport('http');
                setName(item.name);
                setUrl(item.url);
                setAuthKind(item.authKind);
              }}>
              Add {item.name}
            </button>
          ))}
          <button type="button" className="ghost" onClick={() => setAdding(true)}>
            Add a connector to Ava
          </button>
        </div>
      )}
    </>
  );
}

/** One connector opened: its tools with their schemas, its latest calls, and edit / sign out / remove. */
function ConnectorDetail({
  connector,
  connectors,
  change,
  send,
}: {
  connector: BrainConnector;
  connectors: BrainConnector[];
  change: ChangeFn;
  send: SendFn;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(connector.name);
  const [url, setUrl] = useState(connector.url);
  const stdio = connector.transport === 'stdio';
  const problem = !stdio && url.trim() ? connectorUrlProblem(url) : null;

  const openEdit = (on: boolean) => {
    // Always from what Ava Brain has now, never what was typed and left
    setName(connector.name);
    setUrl(connector.url);
    setEditing(on);
  };
  const saveEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || !name.trim()) return;
    const next: BrainConnectorChange = {
      kind: 'edit',
      id: connector.id,
      ...(name.trim() !== connector.name ? { name: name.trim() } : {}),
      ...(!stdio && url.trim() !== connector.url ? { url: url.trim() } : {}),
    };
    await change(connectors, next, 'Saved.', () => setEditing(false));
  };

  return (
    <div className="conn-tools">
      {stdio && connector.command ? (
        <p className="muted conn-hint">
          Runs: <code>{[connector.command.command, ...connector.command.args].join(' ')}</code>
        </p>
      ) : null}
      {connector.tools.length ? null : <p className="muted conn-hint">No tools yet: it lists them once it connects.</p>}
      {connector.tools.map(tool => (
        <ToolRow key={tool.tool} tool={tool} connector={connector} connectors={connectors} change={change} />
      ))}
      <details className="conn-log">
        <summary>Recent calls ({connector.calls.length})</summary>
        {connector.calls.length ? (
          <ul className="conn-hint">
            {connector.calls.map(call => (
              <li key={`${call.at}-${call.tool}`}>{callLine(call)}</li>
            ))}
          </ul>
        ) : (
          <p className="muted conn-hint">No calls since Ava Brain started. Inputs and answers are never kept here.</p>
        )}
      </details>
      {editing ? (
        <form className="settings-form conn-add" onSubmit={event => void saveEdit(event)}>
          <label>
            Name
            <input value={name} onChange={event => setName(event.target.value)} />
          </label>
          {stdio ? null : (
            <label>
              Address
              <input value={url} aria-invalid={Boolean(problem)} onChange={event => setUrl(event.target.value)} />
            </label>
          )}
          <span className="muted conn-hint">
            {problem ??
              (stdio
                ? 'To run another program, remove this one and add it again.'
                : 'A new address forgets its key and tool choices: you set them again.')}
          </span>
          <span className="conn-actions">
            <button type="submit" className="primary" disabled={Boolean(problem) || !name.trim()}>
              Save
            </button>
            <button type="button" className="ghost" onClick={() => openEdit(false)}>
              Cancel
            </button>
          </span>
        </form>
      ) : null}
      <span className="conn-actions">
        {editing ? null : (
          <button type="button" className="ghost" onClick={() => openEdit(true)}>
            Edit
          </button>
        )}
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
  );
}

function ToolRow({
  tool,
  connector,
  connectors,
  change,
}: {
  tool: BrainConnectorTool;
  connector: BrainConnector;
  connectors: BrainConnector[];
  change: ChangeFn;
}) {
  const why = asksWhy(tool);
  return (
    <div className="conn-tool">
      <Row label={tool.title || tool.tool} hint={[toolHint(tool), why].filter(Boolean).join(' · ')}>
        <label className="conn-hint">
          <input
            type="checkbox"
            checked={tool.confirm}
            disabled={tool.state === 'missing'}
            onChange={event =>
              void change(connectors, {
                kind: 'tool-confirm',
                id: connector.id,
                tool: tool.tool,
                confirm: event.target.checked,
              })
            }
          />{' '}
          Always ask
        </label>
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
            <option key={policy} value={policy} disabled={policy === 'read' && !canRunAlone(tool)}>
              {POLICY_WORDS[policy]}
            </option>
          ))}
        </select>
      </Row>
      {tool.schema ? (
        <details className="conn-schema">
          <summary className="conn-hint">
            Inputs · Ava calls it <code>{tool.qualified}</code>
          </summary>
          <pre>{tool.schema}</pre>
        </details>
      ) : null}
    </div>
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
          placeholder={connector.authKind === 'header' ? `Paste its key (${connector.headerName})` : 'Paste its token'}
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
