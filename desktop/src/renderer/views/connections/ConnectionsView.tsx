import { DESKTOP_CONNECTIONS_ROUTES, desktopConnectionsReplySchema } from '@protocol';
import type { ConnectionsChange, DesktopConnectionsReply, MirrorConnector, MirrorTool } from '@protocol';
import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { z } from 'zod';
import { encodeQr, qrPath } from '../../../../../src/side-panel/whatsapp-remote/qr';
import { callView, Page, Row, Section, Status, Toggle, useView } from '../ui';
import type { ViewProps } from '../registry';
import {
  CALENDAR_WORDS,
  confirmWords,
  connectorHint,
  connectorUrlProblem,
  freshness,
  POLICY_WORDS,
  recentFailure,
  SECTIONS,
  toggledCalendars,
  withPending,
  chosenCalendars,
  shortPath,
  toolHint,
  uptime,
  waiting,
  whatsappLine,
} from './connections-text';
import { BrainConnectors } from './BrainConnectors';
import { ConnectionHealthList } from './ConnectionHealth';
import { WhatsAppMore } from '../whatsapp/WhatsAppMore';
import './connections.css';

const okSchema = z.object({ ok: z.literal(true) }).passthrough();
type Note = { tone: 'ok' | 'error'; text: string } | null;
// A change that widens access, waiting for his second click
type Asking = { change: ConnectionsChange; words: string; answer: (done: boolean) => void } | null;
const DATA_URL_IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

/**
 * The extension's Connections page in the app (docs/desktop-port.md §3, connections), in its order: Connectors,
 * Obsidian, Calendar, Ava Brain, WhatsApp. The browser's connectors and choices come from the picture it sends Ava
 * Brain, and a change waits there until the browser makes it; the vaults, the Mac's Calendar and WhatsApp are Ava
 * Brain's own. Anything that gives Ava more access asks for a second click first.
 */
export function ConnectionsView({ active }: ViewProps) {
  const { loaded, reload } = useView(DESKTOP_CONNECTIONS_ROUTES.read, desktopConnectionsReplySchema, {
    active,
    everyMs: 4000,
  });
  const [note, setNote] = useState<Note>(null);
  const [asking, setAsking] = useState<Asking>(null);

  const call = async (path: string, body: unknown, done?: string): Promise<boolean> => {
    setNote(null);
    try {
      await callView(path, body, okSchema);
      if (done) setNote({ tone: 'ok', text: done });
      return true;
    } catch (error) {
      setNote({ tone: 'error', text: (error as Error).message });
      return false;
    } finally {
      reload();
    }
  };
  // Resolves once it is saved (true) or he says no or it fails (false); a change that widens access waits for his answer
  const change = (reply: DesktopConnectionsReply, next: ConnectionsChange, done = 'Saved: the browser makes it.') => {
    const words = confirmWords(reply.mirror, withPending(reply, next));
    if (!words) return call(DESKTOP_CONNECTIONS_ROUTES.change, { change: next }, done);
    asking?.answer(false);
    return new Promise<boolean>(answer => setAsking({ change: next, words, answer }));
  };
  const confirm = async () => {
    if (!asking) return;
    setAsking(null);
    asking.answer(
      await call(
        DESKTOP_CONNECTIONS_ROUTES.change,
        { change: asking.change, confirmed: true },
        'Saved: the browser makes it.',
      ),
    );
  };
  const cancel = () => {
    asking?.answer(false);
    setAsking(null);
  };

  return (
    <Page>
      <h1 className="conn-title">Connections</h1>
      <ConnectionHealthList active={active} />
      <BrainConnectors active={active} />
      <Status loaded={loaded}>
        {reply => (
          <>
            {freshness(reply, Date.now()) ? <div className="note note-hold">{freshness(reply, Date.now())}</div> : null}
            {recentFailure(reply, Date.now()) ? (
              <div className="note note-error">
                The browser could not make a change: {recentFailure(reply, Date.now())?.message}
              </div>
            ) : null}
            {note ? <div className={`note note-${note.tone}`}>{note.text}</div> : null}
            {asking ? (
              <div className="note note-hold conn-ask" role="alertdialog" aria-label="Confirm more access">
                <span>{asking.words}</span>
                <span className="conn-actions">
                  <button type="button" className="primary" onClick={() => void confirm()}>
                    Confirm
                  </button>
                  <button type="button" className="ghost" onClick={cancel}>
                    Cancel
                  </button>
                </span>
              </div>
            ) : null}
            <Connectors reply={reply} change={change} />
            <Obsidian reply={reply} change={change} />
            <Calendar reply={reply} change={change} call={call} />
            <Section title={SECTIONS.brain}>
              <Row
                label="Running on this Mac"
                hint={`Version ${reply.brain.version} · ${uptime(reply.brain.startedAt, Date.now())}`}
              />
            </Section>
            <WhatsApp reply={reply} call={call} />
          </>
        )}
      </Status>
      <WhatsAppMore active={active} />
    </Page>
  );
}

type ChangeFn = (reply: DesktopConnectionsReply, next: ConnectionsChange, done?: string) => Promise<boolean>;

function Connectors({ reply, change }: { reply: DesktopConnectionsReply; change: ChangeFn }) {
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [signIn, setSignIn] = useState<'none' | 'oauth'>('none');
  const connectors = reply.mirror?.connectors ?? [];
  const problem = url.trim() ? connectorUrlProblem(url) : null;

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || !name.trim() || !url.trim()) return;
    const queued = await change(reply, { kind: 'connector-add', name: name.trim(), url: url.trim(), authKind: signIn });
    if (!queued) return;
    setAdding(false);
    setName('');
    setUrl('');
  };

  return (
    <Section
      title={SECTIONS.connectors}
      hint={`${connectors.length} set up in your browser. Signing in and choosing workspaces are in the browser’s Connectors.`}>
      {connectors.map(connector => (
        <div key={connector.id} className="conn-connector">
          <Row label={connector.name} hint={connectorHint(connector)}>
            {waiting(reply, item => 'id' in item && item.id === connector.id) ? (
              <span className="chip chip-hold">
                <span className="dot" />
                Waits for the browser
              </span>
            ) : null}
            <button
              type="button"
              className="ghost"
              aria-expanded={open === connector.id}
              onClick={() => setOpen(open === connector.id ? null : connector.id)}>
              Tools ({connector.tools.length})
            </button>
            <Toggle
              label={`${connector.name} on`}
              checked={connector.status !== 'disabled'}
              onChange={on => void change(reply, { kind: 'connector-enabled', id: connector.id, enabled: on })}
            />
          </Row>
          {open === connector.id ? <Tools reply={reply} connector={connector} change={change} /> : null}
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
          <span className="muted conn-hint">{problem ?? 'The server’s MCP address, often ending in /mcp.'}</span>
          <label>
            Sign-in
            <select value={signIn} onChange={event => setSignIn(event.target.value as 'none' | 'oauth')}>
              <option value="none">None</option>
              <option value="oauth">Sign in with the service (in the browser)</option>
            </select>
          </label>
          <span className="muted conn-hint">
            A server that needs a token is added in the browser, where the token is kept.
          </span>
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
          <button type="button" className="ghost" disabled={!reply.mirror} onClick={() => setAdding(true)}>
            Add a custom server
          </button>
        </div>
      )}
    </Section>
  );
}

function Tools({
  reply,
  connector,
  change,
}: {
  reply: DesktopConnectionsReply;
  connector: MirrorConnector;
  change: ChangeFn;
}) {
  if (!connector.tools.length) return <p className="muted conn-tools">No tools listed yet.</p>;
  const set = (tool: MirrorTool, policy: MirrorTool['policy']) =>
    void change(reply, { kind: 'tool-policy', id: connector.id, tool: tool.tool, hash: tool.hash, policy });
  return (
    <div className="conn-tools">
      {connector.tools.map(tool => (
        <Row key={tool.tool} label={tool.title || tool.tool} hint={toolHint(tool)}>
          <select
            aria-label={`${tool.tool}: how it runs`}
            value={tool.policy}
            disabled={tool.state === 'missing' || connector.status === 'disabled'}
            onChange={event => set(tool, event.target.value as MirrorTool['policy'])}>
            {(['off', 'approve', 'read'] as const).map(policy => (
              <option key={policy} value={policy}>
                {POLICY_WORDS[policy]}
              </option>
            ))}
          </select>
        </Row>
      ))}
    </div>
  );
}

function Obsidian({ reply, change }: { reply: DesktopConnectionsReply; change: ChangeFn }) {
  const chosen = reply.mirror?.obsidian;
  const syncHint = chosen?.vaultId
    ? chosen.lastError
      ? `The last sync failed: ${chosen.lastError}`
      : 'Through Ava Brain on your Mac, every 10 minutes, with the browser closed too.'
    : reply.vaults.vaults.some(vault => vault.usable)
      ? // Found but none chosen is not connected: no note reaches memory until he picks one (#33)
        'Pick your vault: not connected yet, Ava reads no notes until you choose one.'
      : 'Ava Brain reads and writes the vault on your Mac.';
  return (
    <Section title={SECTIONS.obsidian} hint={syncHint}>
      {reply.vaults.vaults.length === 0 ? (
        <p className="muted">Ava Brain found no vaults in Obsidian’s list. Choose one by its folder in the browser.</p>
      ) : (
        reply.vaults.vaults.map(vault => {
          const on = chosen?.vaultId === vault.id;
          return (
            <Row
              key={vault.id}
              label={vault.name}
              hint={vault.usable ? shortPath(vault.path) : 'Not found on this Mac any more'}>
              {on ? (
                <span className="chip chip-ok">
                  <span className="dot" />
                  In use
                </span>
              ) : (
                <button
                  type="button"
                  className="ghost"
                  disabled={!vault.usable || !reply.mirror}
                  onClick={() =>
                    void change(reply, {
                      kind: 'obsidian',
                      vault: { id: vault.id, path: vault.path, name: vault.name },
                    })
                  }>
                  Use {vault.name}
                </button>
              )}
            </Row>
          );
        })
      )}
      {chosen ? (
        <Row label="Read my notes into memory" hint="Notes outside Ava’s own folder.">
          <Toggle
            label="Read my notes into memory"
            checked={chosen.readNotes}
            disabled={!chosen.vaultId}
            onChange={on => void change(reply, { kind: 'obsidian', readNotes: on })}
          />
        </Row>
      ) : null}
      {chosen?.vaultId ? (
        <div className="conn-actions">
          <button type="button" className="ghost" onClick={() => void change(reply, { kind: 'obsidian', vault: null })}>
            Stop using the vault
          </button>
        </div>
      ) : null}
    </Section>
  );
}

function Calendar({
  reply,
  change,
  call,
}: {
  reply: DesktopConnectionsReply;
  change: ChangeFn;
  call: (path: string, body: unknown, done?: string) => Promise<boolean>;
}) {
  const settings = reply.mirror?.calendar;
  const { access, calendars, message } = reply.calendar;
  const chosen = chosenCalendars(reply);
  const toggleCalendar = (id: string, on: boolean) =>
    void change(reply, { kind: 'calendar', macCalendarIds: toggledCalendars(reply, id, on) });
  return (
    <Section title={SECTIONS.calendar}>
      <Row label="Read from your Mac’s Calendar" hint={message ?? CALENDAR_WORDS[access]}>
        {access === 'not_determined' || access === 'denied' || access === 'write_only' ? (
          <button
            type="button"
            className="ghost"
            onClick={() => void call(DESKTOP_CONNECTIONS_ROUTES.calendar, {}, 'Answer the prompt on your Mac.')}>
            Allow access
          </button>
        ) : null}
        {settings ? (
          <Toggle
            label="Read from your Mac’s Calendar"
            checked={settings.macEnabled}
            onChange={on => void change(reply, { kind: 'calendar', macEnabled: on })}
          />
        ) : null}
      </Row>
      {settings?.macEnabled && access === 'granted'
        ? calendars.map(item => (
            <Row key={item.id} label={item.title} hint={item.account}>
              <Toggle
                label={item.title}
                checked={chosen === null || chosen.includes(item.id)}
                onChange={on => toggleCalendar(item.id, on)}
              />
            </Row>
          ))
        : null}
      {settings ? (
        <>
          <Row
            label="Or the secret iCal address"
            hint={settings.icsSet ? 'Saved in the browser.' : 'Not set. It is typed in the browser and stays there.'}
          />
          <Row label="Remind me before meetings">
            <select
              aria-label="Remind me before meetings"
              value={settings.reminders ? String(settings.remindMinutes) : 'off'}
              onChange={event =>
                void change(
                  reply,
                  event.target.value === 'off'
                    ? { kind: 'calendar', reminders: false }
                    : { kind: 'calendar', reminders: true, remindMinutes: Number(event.target.value) },
                )
              }>
              <option value="off">Off</option>
              {[...new Set([1, 2, 5, 10, 15, 30, settings.remindMinutes])]
                .filter(minutes => minutes > 0)
                .sort((a, b) => a - b)
                .map(minutes => (
                  <option key={minutes} value={String(minutes)}>
                    {minutes} min before
                  </option>
                ))}
            </select>
          </Row>
        </>
      ) : null}
    </Section>
  );
}

function LinkCode({ code }: { code: string }) {
  const path = useMemo(() => {
    if (DATA_URL_IMAGE.test(code)) return null;
    try {
      const modules = encodeQr(code);
      return { d: qrPath(modules), size: modules.length + 8 };
    } catch {
      return null;
    }
  }, [code]);
  const label = 'WhatsApp link code';
  if (path) {
    return (
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${path.size} ${path.size}`}
        className="conn-qr"
        shapeRendering="crispEdges">
        <path d={path.d} fill="#000" />
      </svg>
    );
  }
  return DATA_URL_IMAGE.test(code) ? <img src={code} alt={label} className="conn-qr" /> : null;
}

function WhatsApp({
  reply,
  call,
}: {
  reply: DesktopConnectionsReply;
  call: (path: string, body: unknown, done?: string) => Promise<boolean>;
}) {
  const [asking, setAsking] = useState(false);
  const status = reply.whatsapp;
  const linked = status.state === 'linked' || status.state === 'disconnected';
  const run = (action: 'link' | 'unlink' | 'restart', confirmed = false) =>
    void call(DESKTOP_CONNECTIONS_ROUTES.whatsapp, { action, confirmed });
  return (
    <Section
      title={SECTIONS.whatsapp}
      hint="Message Ava in your own “Message yourself” chat and she answers. She only ever talks to you, and anything that sends asks you first.">
      <Row label="WhatsApp" hint={whatsappLine(status)}>
        {linked ? (
          <>
            {status.state === 'disconnected' ? (
              <button type="button" className="ghost" onClick={() => run('restart')}>
                Reconnect
              </button>
            ) : null}
            <button type="button" className="ghost" onClick={() => run('unlink')}>
              Log out
            </button>
          </>
        ) : status.state === 'scan' || status.state === 'starting' ? null : asking ? (
          <span className="conn-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setAsking(false);
                run('link', true);
              }}>
              Confirm: link
            </button>
            <button type="button" className="ghost" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <button type="button" className="ghost" onClick={() => setAsking(true)}>
            {status.state === 'failed' ? 'Try again' : 'Link WhatsApp'}
          </button>
        )}
      </Row>
      {asking ? (
        <div className="note note-hold">Linking lets Ava write to you on WhatsApp. Confirm to link.</div>
      ) : null}
      {status.state === 'scan' && status.qr ? (
        <div className="conn-scan">
          <LinkCode code={status.qr} />
          <p className="muted">
            On your phone open WhatsApp › Settings › Linked devices › Link a device, and scan this code. It changes
            every few seconds.
          </p>
        </div>
      ) : null}
    </Section>
  );
}
