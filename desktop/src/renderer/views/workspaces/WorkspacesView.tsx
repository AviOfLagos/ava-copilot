import { Star } from 'lucide-react';
import { workspaceStamp } from '@protocol';
import type {
  DesktopWorkspacesReply,
  MirrorOffer,
  MirrorPlaceItem,
  MirrorWorkspace,
  WorkspacesChange,
} from '@protocol';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { ViewProps } from '../registry';
import { Page, Row, Section, Status } from '../ui';
import { useWorkspaces, WaitingChip } from './data';
import {
  ACCOUNT_LABELS,
  KIND_WORDS,
  keywordsFromText,
  moveLine,
  nameTaken,
  offerTitle,
  setByWords,
  undoLeft,
  waiting,
  workspaceHint,
  WORKSPACES_HINT,
} from './workspaces-text';
import { Icon } from '../../icons';

type Change = (next: WorkspacesChange, confirm?: string, done?: string) => Promise<boolean>;

/**
 * The extension's Workspaces in the app (docs/desktop-port.md §3, wave 2): each workspace with what is in it, the star
 * for the default, its name and words, and Ava's offers to move things with their Undo. Everything here is read from
 * the picture the browser sends Ava Brain, and every change waits there until the browser makes it with its own code:
 * a move here is his own placing, and Ava's offers never move what he placed himself.
 */
export function WorkspacesView({ active }: ViewProps) {
  const { loaded, change, notes } = useWorkspaces(active);
  return (
    <Page>
      <header className="ws-head">
        <h1>Workspaces</h1>
        <p className="muted">{WORKSPACES_HINT}</p>
      </header>
      <Status loaded={loaded}>
        {reply => (
          <>
            {notes(reply)}
            {reply.mirror ? <Picture reply={reply} change={change} /> : null}
          </>
        )}
      </Status>
    </Page>
  );
}

function Picture({ reply, change }: { reply: DesktopWorkspacesReply; change: Change }) {
  const mirror = reply.mirror!;
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      {mirror.offers.length ? (
        <Section title="Ava’s offers" hint="Nothing moves until you say yes. What you placed yourself stays put.">
          {mirror.offers.map(offer => (
            <Offer key={offer.id} offer={offer} reply={reply} change={change} />
          ))}
        </Section>
      ) : null}
      <Section title="Workspaces">
        {mirror.workspaces.map(workspace => (
          <div key={workspace.id} className="ws-item">
            <Row label={workspace.name} hint={workspaceHint(workspace)}>
              {waiting(reply, item => 'id' in item && item.id === workspace.id) ? <WaitingChip /> : null}
              <button
                type="button"
                className={workspace.isDefault ? 'ws-star ws-star-on' : 'ws-star'}
                aria-pressed={workspace.isDefault}
                aria-label={
                  workspace.isDefault
                    ? `${workspace.name} is the default workspace`
                    : `Make ${workspace.name} the default workspace`
                }
                title={workspace.isDefault ? 'The default workspace' : 'Make it the default'}
                onClick={() =>
                  void change({ kind: 'workspace-default', id: workspace.isDefault ? null : workspace.id })
                }>
                <Icon icon={Star} fill={workspace.isDefault ? 'currentColor' : 'none'} />
              </button>
              <button
                type="button"
                className="ghost"
                aria-expanded={open === workspace.id}
                onClick={() => setOpen(open === workspace.id ? null : workspace.id)}>
                {open === workspace.id ? 'Close' : 'Open'}
              </button>
            </Row>
            {open === workspace.id ? (
              <div className="ws-open">
                {/* A new reading from the browser starts the form again from it */}
                <Editor key={workspaceStamp(workspace)} workspace={workspace} all={mirror.workspaces} change={change} />
                <Items items={workspace.items} here={workspace.id} reply={reply} change={change} />
              </div>
            ) : null}
          </div>
        ))}
      </Section>
      <Section
        title="In no workspace"
        hint={
          mirror.unplacedCount > mirror.unplaced.length
            ? `${mirror.unplaced.length} of ${mirror.unplacedCount} shown.`
            : 'Move one to a workspace: it stays there, Ava never moves it again.'
        }>
        {mirror.unplaced.length ? (
          <Items items={mirror.unplaced} here={null} reply={reply} change={change} />
        ) : (
          <div className="empty-line">Everything is in a workspace.</div>
        )}
      </Section>
      {mirror.moves.length ? (
        <Section title="Recent moves">
          {mirror.moves.map(move => (
            <Row key={move.id} label={moveLine(move)} hint={undoLeft(move, Date.now())}>
              {waiting(reply, item => item.kind === 'move-undo' && item.moveId === move.id) ? <WaitingChip /> : null}
              <button
                type="button"
                className="ghost"
                onClick={() =>
                  void change({ kind: 'move-undo', moveId: move.id }, undefined, 'Undo saved: the browser makes it.')
                }>
                Undo
              </button>
            </Row>
          ))}
        </Section>
      ) : null}
    </>
  );
}

function Editor({ workspace, all, change }: { workspace: MirrorWorkspace; all: MirrorWorkspace[]; change: Change }) {
  const [name, setName] = useState(workspace.name);
  const [about, setAbout] = useState(workspace.about);
  const [keywords, setKeywords] = useState(workspace.keywords.join(', '));
  const [accounts, setAccounts] = useState<MirrorWorkspace['accounts']>(workspace.accounts);
  // The reading he started from: a change made on another one is refused
  const base = workspaceStamp(workspace);
  const clash = nameTaken(all, workspace.id, name);

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || clash) return;
    const cleanAccounts = Object.fromEntries(
      Object.entries(accounts).filter(([, value]) => typeof value === 'string' && value.trim()),
    );
    void change({
      kind: 'workspace-edit',
      id: workspace.id,
      base,
      name: name.trim(),
      about,
      keywords: keywordsFromText(keywords),
      accounts: cleanAccounts,
    });
  };

  return (
    <form className="settings-form ws-form" onSubmit={save}>
      <label>
        Name
        <input value={name} aria-invalid={Boolean(clash)} onChange={event => setName(event.target.value)} />
      </label>
      {clash ? (
        <span role="alert" className="ws-error">
          {clash}
        </span>
      ) : null}
      <label>
        What it is, and what the copilot should know
        <textarea rows={3} value={about} onChange={event => setAbout(event.target.value)} />
      </label>
      <label>
        Words that mean this workspace, separated by commas
        <input value={keywords} onChange={event => setKeywords(event.target.value)} />
      </label>
      <fieldset className="ws-accounts">
        <legend>Accounts to act as</legend>
        {ACCOUNT_LABELS.map(account => (
          <label key={account.key}>
            {account.label}
            <input
              value={accounts[account.key] ?? ''}
              placeholder={account.placeholder}
              onChange={event => setAccounts({ ...accounts, [account.key]: event.target.value })}
            />
          </label>
        ))}
      </fieldset>
      <span className="ws-actions">
        <button type="submit" className="primary" disabled={!name.trim() || Boolean(clash)}>
          Save
        </button>
      </span>
    </form>
  );
}

function Items({
  items,
  here,
  reply,
  change,
}: {
  items: MirrorPlaceItem[];
  here: string | null;
  reply: DesktopWorkspacesReply;
  change: Change;
}) {
  const others = (reply.mirror?.workspaces ?? []).filter(item => item.id !== here);
  if (!items.length) return <p className="muted ws-none">Nothing in it yet.</p>;
  return (
    <ul className="ws-things" aria-label="What is in it">
      {items.map(item => (
        <li key={`${item.kind}:${item.id}`}>
          <span className="ws-kind">{KIND_WORDS[item.kind]}</span>
          <span className="ws-thing">{item.title || '(untitled)'}</span>
          <span className="muted ws-by">{setByWords(item.setBy)}</span>
          {waiting(
            reply,
            next => next.kind === 'item-move' && next.ref.id === item.id && next.ref.kind === item.kind,
          ) ? (
            <WaitingChip />
          ) : null}
          <select
            aria-label={`Move ${item.title} to`}
            value=""
            onChange={event =>
              event.target.value &&
              void change(
                { kind: 'item-move', ref: { kind: item.kind, id: item.id }, from: here, to: event.target.value },
                undefined,
                'Move saved: the browser makes it.',
              )
            }>
            <option value="">Move to…</option>
            {others.map(workspace => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </select>
        </li>
      ))}
    </ul>
  );
}

function Offer({ offer, reply, change }: { offer: MirrorOffer; reply: DesktopWorkspacesReply; change: Change }) {
  const key = (item: { kind: string; id: string }) => `${item.kind}:${item.id}`;
  const [ticked, setTicked] = useState(() => new Set(offer.items.map(key)));
  const chosen = offer.items.filter(item => ticked.has(key(item)));
  const pending = waiting(reply, item => 'offerId' in item && item.offerId === offer.id);
  return (
    <div className="ws-offer">
      <Row label={offerTitle(offer)}>{pending ? <WaitingChip /> : null}</Row>
      <ul className="ws-things">
        {offer.items.map(item => (
          <li key={key(item)}>
            <label className="ws-tick">
              <input
                type="checkbox"
                checked={ticked.has(key(item))}
                onChange={event => {
                  const next = new Set(ticked);
                  if (event.target.checked) next.add(key(item));
                  else next.delete(key(item));
                  setTicked(next);
                }}
              />
              <span className="ws-kind">{KIND_WORDS[item.kind]}</span>
              <span className="ws-thing">{item.title}</span>
            </label>
          </li>
        ))}
      </ul>
      <span className="ws-actions ws-offer-actions">
        <button
          type="button"
          className="primary"
          disabled={!chosen.length || pending}
          onClick={() =>
            void change(
              { kind: 'offer-accept', offerId: offer.id, refs: chosen.map(item => ({ kind: item.kind, id: item.id })) },
              undefined,
              `Saved: the browser moves ${chosen.length} to ${offer.workspaceName}.`,
            )
          }>
          Move {chosen.length} to {offer.workspaceName}
        </button>
        <button
          type="button"
          className="ghost"
          disabled={pending}
          onClick={() => void change({ kind: 'offer-dismiss', offerId: offer.id }, undefined, 'Left where they are.')}>
          Not now
        </button>
      </span>
    </div>
  );
}
