import { DESKTOP_WHATSAPP_ROUTES, desktopWhatsAppReplySchema } from '@protocol';
import type { DesktopWhatsAppReply } from '@protocol';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { callView, Row, Section, Status, useView } from '../ui';
import {
  CODE_LASTS,
  CONFIRM_WORDS,
  codeLine,
  groupLine,
  groupWorkspaceLine,
  guestLine,
  ownerNumber,
  WA_WORDS,
} from './whatsapp-text';
import { WhatsAppNotices } from './Notices';
import './whatsapp.css';

type Note = { tone: 'ok' | 'error'; text: string } | null;
// A change that lets someone new reach Ava, waiting for his second click
type Asking = {
  words: string;
  path: string;
  body: Record<string, unknown>;
  done?: string;
  // Runs once the change is saved
  saved?: () => void;
} | null;

/**
 * The rest of the extension's Settings › Connections › WhatsApp, on Ava Brain's own WhatsApp: his phone and number,
 * a test message, the folders Ava may send files from, guests and their join codes, and the groups Ava is on in.
 * Shown under the WhatsApp link on the Connections page. Ava Brain refuses a widening without `confirmed`, so the
 * second click here is the only way one happens.
 */
export function WhatsAppMore({ active }: { active: boolean }) {
  const { loaded, reload } = useView(DESKTOP_WHATSAPP_ROUTES.read, desktopWhatsAppReplySchema, {
    active,
    everyMs: 5000,
  });
  const [note, setNote] = useState<Note>(null);
  const [asking, setAsking] = useState<Asking>(null);

  const call = async (path: string, body: Record<string, unknown> = {}, done?: string): Promise<boolean> => {
    setNote(null);
    try {
      await callView(path, body, desktopWhatsAppReplySchema);
      if (done) setNote({ tone: 'ok', text: done });
      return true;
    } catch (error) {
      setNote({ tone: 'error', text: (error as Error).message });
      return false;
    } finally {
      reload();
    }
  };
  const ask = (words: string, path: string, body: Record<string, unknown>, done?: string, saved?: () => void) =>
    setAsking({ words, path, body, done, saved });
  const confirm = () => {
    if (!asking) return;
    setAsking(null);
    void call(asking.path, { ...asking.body, confirmed: true }, asking.done).then(ok => ok && asking.saved?.());
  };

  return (
    <Status loaded={loaded}>
      {reply => (
        <div className="wa-more">
          {asking ? (
            <div className="note note-hold wa-ask" role="alertdialog" aria-label="Confirm more access">
              <span>{asking.words}</span>
              <span className="wa-actions">
                <button type="button" className="primary" onClick={confirm}>
                  Confirm
                </button>
                <button type="button" className="ghost" onClick={() => setAsking(null)}>
                  Cancel
                </button>
              </span>
            </div>
          ) : null}
          {note ? <div className={`note note-${note.tone}`}>{note.text}</div> : null}
          {reply.problems.length ? <p className="muted">{reply.problems.join(' ')}</p> : null}
          <Phone reply={reply} call={call} ask={ask} />
          {linked(reply) ? <WhatsAppNotices /> : null}
          <Folders reply={reply} call={call} ask={ask} />
          {/* Guests and groups reach Ava's number: they need WhatsApp linked on this Mac */}
          {linked(reply) ? <Guests reply={reply} call={call} ask={ask} /> : null}
          {linked(reply) ? <Groups reply={reply} call={call} ask={ask} /> : null}
        </div>
      )}
    </Status>
  );
}

const linked = (reply: DesktopWhatsAppReply) =>
  reply.status.state === 'linked' || reply.status.state === 'disconnected';

type Parts = {
  reply: DesktopWhatsAppReply;
  call: (path: string, body?: Record<string, unknown>, done?: string) => Promise<boolean>;
  ask: (words: string, path: string, body: Record<string, unknown>, done?: string, saved?: () => void) => void;
};

function Phone({ reply, call, ask }: Parts) {
  const status = reply.status;
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!linked(reply)) return null;
  const shown = typed ?? status.ownerNumber ?? '';
  const save = (event: FormEvent) => {
    event.preventDefault();
    const read = ownerNumber(shown);
    if ('problem' in read) return setProblem(read.problem);
    setProblem(null);
    // What he typed stays until it is saved: a refused or failed save keeps it for another try
    const saved = () => setTyped(null);
    if (read.number && read.number !== status.ownerNumber) {
      ask(CONFIRM_WORDS.owner, DESKTOP_WHATSAPP_ROUTES.owner, { number: read.number }, 'Saved.', saved);
    } else void call(DESKTOP_WHATSAPP_ROUTES.owner, { number: read.number }, 'Saved.').then(ok => ok && saved());
  };
  return (
    <Section title={WA_WORDS.phoneTitle} hint={WA_WORDS.phoneHint}>
      <Row
        label={WA_WORDS.phoneConnect}
        hint={
          status.connectCode
            ? `${WA_WORDS.phoneSend} ${status.connectCode} · ${WA_WORDS.phoneWaiting}`
            : status.phoneConnected
              ? WA_WORDS.phoneConnected
              : undefined
        }>
        <button type="button" className="ghost" onClick={() => void call(DESKTOP_WHATSAPP_ROUTES.connect)}>
          {status.connectCode ? 'New code' : 'Get code'}
        </button>
      </Row>
      <form className="wa-form" onSubmit={save}>
        <label className="wa-label" htmlFor="wa-owner">
          {WA_WORDS.ownerLabel}
        </label>
        <div className="wa-inline">
          <input
            id="wa-owner"
            inputMode="numeric"
            autoComplete="off"
            value={shown}
            onChange={event => setTyped(event.target.value)}
            placeholder="4915112345678"
          />
          <button type="submit" className="ghost" disabled={typed === null}>
            {WA_WORDS.ownerSave}
          </button>
        </div>
        <span className="row-hint">{problem ?? WA_WORDS.ownerHint}</span>
      </form>
      <Row label={WA_WORDS.test}>
        <button
          type="button"
          className="ghost"
          onClick={() => void call(DESKTOP_WHATSAPP_ROUTES.test, {}, WA_WORDS.testSent)}>
          Send
        </button>
      </Row>
    </Section>
  );
}

function Folders({ reply, call, ask }: Parts) {
  const [path, setPath] = useState('');
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!path.trim()) return;
    ask(`${CONFIRM_WORDS.folder} ${path.trim()}`, DESKTOP_WHATSAPP_ROUTES.folders, {
      action: 'add',
      path: path.trim(),
    });
    setPath('');
  };
  return (
    <Section title={WA_WORDS.foldersTitle} hint={WA_WORDS.foldersHint}>
      {reply.folders.length ? (
        reply.folders.map(folder => (
          <Row key={folder.path} label={folder.path} hint={folder.confirmed ? 'Allowed' : 'Asks first'}>
            <button
              type="button"
              className="ghost"
              aria-label={`Stop sharing ${folder.path}`}
              onClick={() => void call(DESKTOP_WHATSAPP_ROUTES.folders, { action: 'remove', path: folder.path })}>
              Remove
            </button>
          </Row>
        ))
      ) : (
        <p className="muted">{WA_WORDS.foldersNone}</p>
      )}
      <form className="wa-inline" onSubmit={add}>
        <input
          aria-label="Folder to share"
          value={path}
          onChange={event => setPath(event.target.value)}
          placeholder="~/Documents/Shared"
        />
        <button type="submit" className="ghost" disabled={!path.trim()}>
          {WA_WORDS.foldersAdd}
        </button>
      </form>
    </Section>
  );
}

function Guests({ reply, call, ask }: Parts) {
  const [hours, setHours] = useState<number>(CODE_LASTS[0].hours);
  const [singleUse, setSingleUse] = useState(false);
  const guests = DESKTOP_WHATSAPP_ROUTES.guests;
  return (
    <Section title={WA_WORDS.guestsTitle} hint={WA_WORDS.guestsHint}>
      {reply.codes.length ? (
        reply.codes.map(code => (
          <Row key={code.code} label={code.code} hint={codeLine(code)}>
            <button
              type="button"
              className="ghost"
              aria-label={`Revoke ${code.code}`}
              onClick={() => void call(DESKTOP_WHATSAPP_ROUTES.codes, { action: 'revoke', code: code.code })}>
              Revoke
            </button>
          </Row>
        ))
      ) : (
        <p className="muted">{WA_WORDS.guestsNoCodes}</p>
      )}
      <div className="wa-inline">
        <select
          aria-label="How long the code works"
          value={hours}
          onChange={event => setHours(Number(event.target.value))}>
          {CODE_LASTS.map(item => (
            <option key={item.hours} value={item.hours}>
              {item.label}
            </option>
          ))}
        </select>
        <label className="wa-check">
          <input type="checkbox" checked={singleUse} onChange={event => setSingleUse(event.target.checked)} /> One use
        </label>
        <button
          type="button"
          className="ghost"
          onClick={() =>
            ask(CONFIRM_WORDS.code, DESKTOP_WHATSAPP_ROUTES.codes, { action: 'create', hours, singleUse })
          }>
          {WA_WORDS.guestsMake}
        </button>
      </div>
      {reply.guests.length ? (
        reply.guests.map(guest => (
          <Row key={guest.id} label={guest.name} hint={guestLine(guest)}>
            {guest.paused ? (
              <button
                type="button"
                className="ghost"
                onClick={() => ask(CONFIRM_WORDS.resume, guests, { action: 'resume', guestId: guest.id })}>
                Let back in
              </button>
            ) : (
              <button
                type="button"
                className="ghost"
                onClick={() => void call(guests, { action: 'pause', guestId: guest.id })}>
                Pause
              </button>
            )}
            <button
              type="button"
              className="ghost"
              aria-label={`Remove ${guest.name}`}
              onClick={() => void call(guests, { action: 'remove', guestId: guest.id })}>
              Remove
            </button>
          </Row>
        ))
      ) : (
        <p className="muted">{WA_WORDS.guestsNone}</p>
      )}
    </Section>
  );
}

function Groups({ reply, call, ask }: Parts) {
  const path = DESKTOP_WHATSAPP_ROUTES.groups;
  const chooseWorkspace = (groupId: string, workspaceId: string) =>
    workspaceId
      ? ask(CONFIRM_WORDS.workspace, path, { action: 'workspace', groupId, workspaceId })
      : void call(path, { action: 'workspace', groupId, workspaceId: null });
  return (
    <Section title={WA_WORDS.groupsTitle} hint={reply.ownAccount ? WA_WORDS.groupsHintOwn : WA_WORDS.groupsHint}>
      {reply.groups.length ? (
        reply.groups.map(group => (
          <Row key={group.id} label={group.name} hint={groupLine(group, groupWorkspaceLine(group, reply.workspaces))}>
            <select
              aria-label={`${WA_WORDS.groupsWorkspace} for ${group.name}`}
              value={group.workspaceConfirmed ? (group.workspaceId ?? '') : ''}
              onChange={event => chooseWorkspace(group.id, event.target.value)}>
              <option value="">{WA_WORDS.groupsGeneral}</option>
              {reply.workspaces.map(workspace => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
            {group.on ? (
              <select
                aria-label={`${WA_WORDS.groupsMode} in ${group.name}`}
                value={group.mode}
                onChange={event =>
                  event.target.value === 'answer'
                    ? ask(CONFIRM_WORDS.answer, path, { action: 'mode', groupId: group.id, mode: 'answer' })
                    : void call(path, { action: 'mode', groupId: group.id, mode: 'quiet' })
                }>
                <option value="quiet">{WA_WORDS.groupsQuiet}</option>
                <option value="answer">{WA_WORDS.groupsAnswer}</option>
              </select>
            ) : null}
            {group.on ? (
              <button
                type="button"
                className="ghost"
                aria-label={`Turn Ava off in ${group.name}`}
                onClick={() => void call(path, { action: 'off', groupId: group.id })}>
                Turn off
              </button>
            ) : (
              <button
                type="button"
                className="ghost"
                aria-label={`Turn Ava on in ${group.name}`}
                onClick={() => ask(CONFIRM_WORDS.group, path, { action: 'on', groupId: group.id })}>
                Turn on
              </button>
            )}
          </Row>
        ))
      ) : (
        <p className="muted">{WA_WORDS.groupsNone}</p>
      )}
      <p className="muted">{WA_WORDS.groupsManage}</p>
    </Section>
  );
}
