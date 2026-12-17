import { useEffect, useRef, useState } from 'react';
import type { ChatListItem } from '@protocol';
import type { Chats } from './useChats';
import { windowChatId } from '../chat';
import { helperName, helperState } from './helpers-text';
import { emptyLine, scopeChoices } from './chat-workspace';
import type { ChatScope, WorkspaceName } from './chat-workspace';

/**
 * His chats (docs/desktop-chat-parity.md), as Claude's sidebar: search, pinned first, then newest; each one opens,
 * and can be renamed, pinned, opened in its own window or deleted (deleting asks once more). Under a chat's name, the
 * sites it is about (#213); searching a site's name finds them.
 */

export function when(at: number, now = Date.now()): string {
  const day = 24 * 60 * 60_000;
  const date = new Date(at);
  if (now - at < day && new Date(now).getDate() === date.getDate()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (now - at < 7 * day) return date.toLocaleDateString([], { weekday: 'short' });
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/** The sites a chat is about, for its line in the list: "on example.com, docs.example.org". */
export function sitesLabel(sites: string[]): string {
  return sites.length ? `on ${sites.join(', ')}` : '';
}

function Row({ item, current, chats }: { item: ChatListItem; current: boolean; chats: Chats }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(item.title);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(timer);
  }, [confirming]);
  if (renaming) {
    return (
      <li className="chat-item chat-item-current">
        <form
          className="chat-rename"
          onSubmit={event => {
            event.preventDefault();
            setRenaming(false);
            void chats.rename(item.id, name);
          }}>
          <input
            aria-label="Chat name"
            value={name}
            ref={focusOnce}
            maxLength={80}
            onChange={event => setName(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setRenaming(false);
                setName(item.title);
              }
            }}
            onBlur={() => {
              setRenaming(false);
              if (name.trim() && name !== item.title) void chats.rename(item.id, name);
            }}
          />
        </form>
      </li>
    );
  }
  const helpers = item.helpers ?? [];
  return (
    <li className={`chat-item${current ? ' chat-item-current' : ''}`}>
      <button
        type="button"
        className="chat-open"
        aria-current={current || undefined}
        onClick={() => void chats.open(item.id)}
        onDoubleClick={() => {
          setName(item.title);
          setRenaming(true);
        }}>
        <span className="chat-title">
          {item.pinned ? <span aria-label="Pinned">📌 </span> : null}
          {item.voice ? (
            <span className="chat-voice" aria-label="Talked aloud" title="Some of it was said aloud">
              🎙{' '}
            </span>
          ) : null}
          {item.title}
        </span>
        {item.sites.length ? (
          <span className="chat-sites" title="Sites this chat is about">
            {sitesLabel(item.sites)}
          </span>
        ) : null}
        <span className="muted chat-when">{when(item.updatedAt)}</span>
      </button>
      <span className="chat-actions">
        <button
          type="button"
          className="ghost small"
          title={item.pinned ? 'Unpin' : 'Pin to the top'}
          onClick={() => void chats.pin(item.id, !item.pinned)}>
          {item.pinned ? 'Unpin' : 'Pin'}
        </button>
        <button
          type="button"
          className="ghost small"
          title="Open this chat in its own window"
          onClick={() => {
            void window.ava.openChatWindow(item.id);
            // The chat moves to its own window, so this one starts a new chat rather than show it twice
            if (current && !windowChatId(location.search)) chats.startNew();
          }}>
          New window
        </button>
        <button
          type="button"
          className="ghost small"
          title="Rename"
          onClick={() => {
            setName(item.title);
            setRenaming(true);
          }}>
          Rename
        </button>
        <button
          type="button"
          className={`ghost small${confirming ? ' danger' : ''}`}
          title={confirming ? 'Click again to delete for good' : 'Delete this chat'}
          onClick={() => {
            if (!confirming) return setConfirming(true);
            setConfirming(false);
            void chats.remove(item.id);
          }}>
          {confirming ? 'Delete for good?' : 'Delete'}
        </button>
      </span>
      {helpers.length ? (
        <ul className="chat-helpers" aria-label={`Helpers of ${item.title}`}>
          {helpers.map(helper => {
            const state = helperState(helper);
            return (
              <li key={helper.id}>
                <button
                  type="button"
                  className="chat-helper"
                  title="Open the chat this helper works for"
                  onClick={() => void chats.open(item.id)}>
                  <span className={`helper-dot helper-dot-${state.tone}`} aria-hidden="true" />
                  <span className="helper-title">{helperName(helper)}</span>
                  <span className={`helper-state helper-state-${state.tone}`}>{state.words}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

export function ChatList({
  chats,
  currentId,
  searchRef,
  workspace = null,
  drawer = false,
}: {
  chats: Chats;
  currentId: string;
  searchRef: React.RefObject<HTMLInputElement>;
  // The workspace chosen in the rail (#418); null when there are none, and the list is every chat
  workspace?: WorkspaceName | null;
  // Over the thread in a smaller window (chat/layout.ts)
  drawer?: boolean;
}) {
  const choices = scopeChoices(workspace);
  const [typed, setTyped] = useState(chats.query);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const { setQuery } = chats;
  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setQuery(typed.trim()), 200);
    return () => clearTimeout(timer.current);
  }, [typed, setQuery]);
  return (
    <nav className={`chat-list${drawer ? ' chat-drawer chat-drawer-left' : ''}`} aria-label="Chats">
      <div className="chat-list-top">
        <input
          ref={searchRef}
          type="search"
          aria-label="Search chats"
          placeholder="Search chats (⌘K)"
          value={typed}
          onChange={event => setTyped(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape' && typed) {
              event.stopPropagation();
              setTyped('');
            }
          }}
        />
        {choices.length ? (
          <select
            className="chat-scope"
            aria-label="Which chats to show"
            value={chats.scope}
            onChange={event => chats.setScope(event.target.value as ChatScope)}>
            {choices.map(choice => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      {chats.list.length ? (
        <ul>
          {chats.list.map(item => (
            <Row key={item.id} item={item} current={item.id === currentId} chats={chats} />
          ))}
        </ul>
      ) : (
        <p className="muted chat-list-empty">
          {emptyLine(choices.length ? chats.scope : 'all', workspace, Boolean(chats.query))}
        </p>
      )}
    </nav>
  );
}

// Focus the box he just opened (a rename or an edit), once
const focusOnce = (element: HTMLInputElement | HTMLTextAreaElement | null) => element?.focus();
