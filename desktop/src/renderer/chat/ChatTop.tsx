import { Keyboard, PanelRight, Zap } from 'lucide-react';
import { useState } from 'react';
import { Icon } from '../icons';
import type { ModelStatusReply } from '@protocol';
import { modelChoices, presetFor } from '../model-presets';
import type { Chats } from './useChats';
import { GENERAL, shownWorkspace } from './chat-workspace';
import type { WorkspaceName } from './chat-workspace';

/**
 * Above the chat (docs/desktop-chat-parity.md): its name (click to rename), the model this chat uses (Settings'
 * model, or another of the same provider), "Compact now", the chats list's switch and the keyboard shortcuts.
 */

export const SHORTCUTS: [string, string][] = [
  ['Enter', 'Send'],
  ['Shift + Enter', 'New line'],
  ['Escape', 'Stop Ava, or stop her reading'],
  ['↑ in an empty box', 'Edit your last message, or one waiting to send'],
  ['⌘N', 'New chat'],
  ['⌘K', 'Search chats'],
  ['⌘⇧S', 'Show or hide the chats list'],
  ['⌘V', 'Paste a picture or file to attach'],
];

// Kept in step with Ava Brain's permissions/auto.ts
export const AUTO_STILL_ASKS =
  'Sending to someone, your connected services, and anything after Ava read a page or file still ask you.';
export const AUTO_TIP = `Auto: Ava goes ahead in this chat without asking you first. ${AUTO_STILL_ASKS}`;

export function ChatTop({
  chatId,
  chats,
  model,
  listOpen,
  onToggleList,
  hasMessages,
  busy,
  contextOpen = false,
  onToggleContext,
  workspaces = [],
}: {
  chatId: string;
  chats: Chats;
  model: ModelStatusReply | null;
  listOpen: boolean;
  onToggleList: () => void;
  hasMessages: boolean;
  busy: boolean;
  // The context pane (#419); absent in a narrow window, where there is no room for it
  contextOpen?: boolean;
  onToggleContext?: () => void;
  // His workspaces (#418): the chat is filed in one, or in General, and he can move it
  workspaces?: WorkspaceName[];
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [keysOpen, setKeysOpen] = useState(false);
  const title = chats.meta?.title ?? 'New chat';
  const auto = chats.meta?.auto ?? false;
  const set = model?.model ?? null;
  const choices = set ? modelChoices(presetFor(set.provider)) : [];
  const own = chats.meta?.model ?? null;
  if (own && !choices.some(choice => choice.id === own)) choices.push({ id: own, label: own });
  return (
    <div className="chat-top">
      <button
        type="button"
        className="ghost small"
        aria-pressed={listOpen}
        title="Show or hide your chats (⌘⇧S)"
        onClick={onToggleList}>
        {listOpen ? 'Hide chats' : 'Chats'}
      </button>
      {renaming ? (
        <form
          className="chat-top-title"
          onSubmit={event => {
            event.preventDefault();
            setRenaming(false);
            void chats.rename(chatId, name);
          }}>
          <input
            aria-label="Chat name"
            ref={focusOnce}
            value={name}
            maxLength={80}
            onChange={event => setName(event.target.value)}
            onBlur={() => setRenaming(false)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setRenaming(false);
              }
            }}
          />
        </form>
      ) : (
        <button
          type="button"
          className="chat-top-title ghost"
          title={hasMessages ? 'Rename this chat' : undefined}
          disabled={!hasMessages}
          onClick={() => {
            setName(title);
            setRenaming(true);
          }}>
          {title}
        </button>
      )}
      <span className="chat-top-tools">
        {workspaces.length ? (
          <label className="chat-model chat-ws">
            <select
              aria-label="Workspace of this chat"
              title={hasMessages ? 'Move this chat to another workspace' : 'Where this new chat is filed'}
              value={shownWorkspace(chats.meta ? chats.meta.workspaceId : chats.newIn, workspaces)}
              disabled={!chats.meta && hasMessages}
              onChange={event => void chats.setWorkspace(chatId, event.target.value || null)}>
              <option value="">{GENERAL}</option>
              {workspaces.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {set ? (
          <label className="chat-model">
            <span className="muted">Model</span>
            <select
              aria-label="Model for this chat"
              value={own ?? ''}
              onChange={event => void chats.setModel(event.target.value || null)}>
              <option value="">{`${set.model} (from Settings)`}</option>
              {choices
                .filter(choice => choice.id !== set.model)
                .map(choice => (
                  <option key={choice.id} value={choice.id}>
                    {choice.label}
                  </option>
                ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          className={`ghost small auto-switch${auto ? ' auto-on' : ''}`}
          aria-pressed={auto}
          title={auto ? `Auto is on: Ava goes ahead without asking. ${AUTO_STILL_ASKS}` : AUTO_TIP}
          onClick={() => void chats.setAuto(!auto)}>
          <Icon icon={Zap} size={14} />
          {auto ? 'Auto on' : 'Auto'}
        </button>
        {hasMessages ? (
          <button
            type="button"
            className="ghost small"
            disabled={busy || chats.compacting}
            title="Summarise older messages so Ava reads less (she still shows them all)"
            onClick={() => void chats.compact()}>
            {chats.compacting ? 'Compacting…' : 'Compact'}
          </button>
        ) : null}
        <button
          type="button"
          className="ghost small"
          aria-expanded={keysOpen}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts"
          onClick={() => setKeysOpen(open => !open)}>
          <Icon icon={Keyboard} size={15} />
        </button>
        {onToggleContext ? (
          <button
            type="button"
            className="ghost small"
            aria-pressed={contextOpen}
            aria-label="Context pane"
            title={contextOpen ? 'Hide context' : 'Show context: what Ava used, people and tasks'}
            onClick={onToggleContext}>
            <Icon icon={PanelRight} size={15} />
          </button>
        ) : null}
      </span>
      {keysOpen ? (
        <div className="card chat-keys" role="dialog" aria-label="Keyboard shortcuts">
          <dl>
            {SHORTCUTS.map(([keys, what]) => (
              <div key={keys}>
                <dt>
                  <kbd>{keys}</kbd>
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
          <button type="button" className="ghost small" onClick={() => setKeysOpen(false)}>
            Close
          </button>
        </div>
      ) : null}
    </div>
  );
}

// Focus the box he just opened (a rename or an edit), once
const focusOnce = (element: HTMLInputElement | HTMLTextAreaElement | null) => element?.focus();
