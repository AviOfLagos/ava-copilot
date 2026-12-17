import { CalendarDays, Inbox, ListChecks } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { DesktopWorkspacesReply, MirrorOffer, MirrorPlaceItem, WorkspacesChange } from '@protocol';
import { Icon } from '../../icons';
import type { ViewProps } from '../registry';
import { Page, Status } from '../ui';
import { useWorkspaces, WaitingChip } from '../workspaces/data';
import { KIND_WORDS, setByWords, waiting } from '../workspaces/workspaces-text';
import { itemsOf, offersFor, shownWorkspace, statsOf } from './place-text';
import { WorkspaceTabs } from './WorkspaceTabs';
import { ChatsPanel, useWorkspaceChats } from './WorkspaceChats';
import './workspace.css';

type Change = (next: WorkspacesChange, confirm?: string, done?: string) => Promise<boolean>;

/**
 * One workspace's overview (direction B, issue #420): its numbers, its tasks, chats and meetings, and what Ava thinks
 * belongs here from General. "Move here" is his own click (`item-move`); "Not this one" answers Ava's offer. Read from
 * the picture the browser sends Ava Brain; the browser makes every change.
 */
export function WorkspaceView({ active, go, openChat, workspace: chosen = null }: ViewProps) {
  const { loaded, change, notes } = useWorkspaces(active);
  // The workspace shown is the one chosen in the rail (or the default): its Ava Brain chats are read for it
  const shownId =
    loaded.state === 'ok' && loaded.data.mirror ? (shownWorkspace(loaded.data.mirror, chosen)?.id ?? null) : null;
  const brain = useWorkspaceChats(active && shownId !== null, shownId);
  return (
    <Page wide>
      <Status loaded={loaded}>
        {reply => {
          const workspace = reply.mirror ? shownWorkspace(reply.mirror, chosen) : null;
          if (!reply.mirror || !workspace) {
            return (
              <>
                {notes(reply)}
                <p className="muted">No workspaces yet. Make one in Workspaces.</p>
                <button type="button" onClick={() => go('workspaces')}>
                  Open Workspaces
                </button>
              </>
            );
          }
          const offers = offersFor(reply.mirror, workspace.id);
          return (
            <>
              <header className="wsv-head">
                <div>
                  <div className="wsv-eyebrow">Workspace</div>
                  <h1>{workspace.name}</h1>
                  <p className="muted wsv-lead">
                    {workspace.about.split('\n')[0] ||
                      'Everything Ava does here stays here; anything she is not sure about lands in General first.'}
                  </p>
                </div>
                <button type="button" className="ghost" onClick={() => go('workspaces')}>
                  Workspace settings
                </button>
              </header>
              <WorkspaceTabs current="workspace" go={go} />
              {notes(reply)}
              <div className="wsv-stats">
                {statsOf(workspace, brain.chats?.length ?? 0).map(stat => (
                  <div key={stat.label} className="wsv-stat">
                    <b>{stat.value}</b>
                    <small>{stat.label}</small>
                  </div>
                ))}
              </div>
              <div className="wsv-cols">
                <Panel
                  title="Tasks"
                  icon={ListChecks}
                  items={itemsOf(workspace, 'task')}
                  onOpen={() => go('ws-tasks')}
                />
                <Panel
                  title="Meetings"
                  icon={CalendarDays}
                  items={itemsOf(workspace, 'meeting')}
                  onOpen={() => go('ws-meetings')}
                />
                <ChatsPanel
                  chats={brain.chats}
                  failed={brain.failed}
                  browser={itemsOf(workspace, 'thread')}
                  openChat={openChat ?? (() => go('chat'))}
                  emptyLine="None here yet. A chat started while this workspace is chosen is filed here."
                />
              </div>
              {offers.length ? (
                <section className="wsv-panel wsv-from" aria-label="From General">
                  <h2>
                    <Icon icon={Inbox} size={14} />
                    From General: Ava thinks these belong here
                    <span className="wsv-n">{offers.reduce((sum, offer) => sum + offer.items.length, 0)}</span>
                  </h2>
                  {offers.map(offer => (
                    <OfferRows key={offer.id} offer={offer} here={workspace.id} reply={reply} change={change} />
                  ))}
                </section>
              ) : null}
            </>
          );
        }}
      </Status>
    </Page>
  );
}

function Panel({
  title,
  icon,
  items,
  onOpen,
}: {
  title: string;
  icon: LucideIcon;
  items: MirrorPlaceItem[];
  // Opens the workspace's own page for these (its Tasks, its Meetings)
  onOpen: () => void;
}) {
  return (
    <section className="wsv-panel" aria-label={title}>
      <h2>
        <Icon icon={icon} size={14} />
        {title}
        <span className="wsv-n">{items.length}</span>
      </h2>
      {items.length ? (
        <ul>
          {items.map(item => (
            <li key={`${item.kind}:${item.id}`}>
              <button type="button" className="wsv-open" onClick={onOpen}>
                <span className="wsv-title">{item.title || '(untitled)'}</span>
              </button>
              <small className="muted">{setByWords(item.setBy)}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted wsv-none">None here yet.</p>
      )}
    </section>
  );
}

function OfferRows({
  offer,
  here,
  reply,
  change,
}: {
  offer: MirrorOffer;
  here: string;
  reply: DesktopWorkspacesReply;
  change: Change;
}) {
  const offerWaits = waiting(reply, item => 'offerId' in item && item.offerId === offer.id);
  // Declining is the offer's answer, for all it holds: with one thing, that is "Not this one"
  const single = offer.items.length === 1;
  const dismiss = () => void change({ kind: 'offer-dismiss', offerId: offer.id }, undefined, 'Left where they are.');
  return (
    <ul>
      {offer.items.map(item => {
        const moving = waiting(
          reply,
          next => next.kind === 'item-move' && next.ref.kind === item.kind && next.ref.id === item.id,
        );
        return (
          <li key={`${item.kind}:${item.id}`}>
            <span className="wsv-kind">{KIND_WORDS[item.kind]}</span>
            <span className="wsv-title">{item.title}</span>
            {moving || offerWaits ? <WaitingChip /> : null}
            <button
              type="button"
              disabled={moving || offerWaits}
              onClick={() =>
                void change(
                  { kind: 'item-move', ref: { kind: item.kind, id: item.id }, from: item.fromWorkspaceId, to: here },
                  undefined,
                  'Move saved: the browser makes it.',
                )
              }>
              Move here
            </button>
            {single ? (
              <button type="button" className="ghost" disabled={offerWaits} onClick={dismiss}>
                Not this one
              </button>
            ) : null}
          </li>
        );
      })}
      {single ? null : (
        <li className="wsv-offer-foot">
          <button type="button" className="ghost" disabled={offerWaits} onClick={dismiss}>
            Not these
          </button>
        </li>
      )}
    </ul>
  );
}
