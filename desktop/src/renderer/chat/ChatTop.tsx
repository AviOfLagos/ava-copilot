import { Ellipsis, MessagesSquare, PanelRight, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import type { ModelStatusReply } from '@protocol';
import { modelChoices, presetFor } from '../model-presets';
import { claudeCodeChoices, claudeCodeLabel, defaultModelLabel } from '../views/models/claude-code-text';
import type { Chats } from './useChats';
import { GENERAL, shownWorkspace } from './chat-workspace';
import { WatchControl } from './WatchControl';
import type { WorkspaceName } from './chat-workspace';

/**
 * Above the chat (docs/desktop-chat-parity.md), in one row: the chats list's switch and the chat's name (click to
 * rename) on the left; the model this chat uses (Settings' model, or another of the same provider), Auto and the
 * context pane's switch as icons on the right, and "Compact" and the keyboard shortcuts under one More menu.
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
  hasContext = false,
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
  // The context pane has something to show; until then its switch rests
  hasContext?: boolean;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [keysOpen, setKeysOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLSpanElement>(null);
  // The More menu closes on Escape or a click anywhere else
  useEffect(() => {
    if (!moreOpen) return;
    const away = (event: MouseEvent) => {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', escape);
    };
  }, [moreOpen]);
  const title = chats.meta?.title ?? 'New chat';
  const auto = chats.meta?.auto ?? false;
  const set = model?.model ?? null;
  // His Claude Code plan (docs/claude-code-model.md): offered when found and signed in; the default when it is on
  const plan = model?.claudeCode;
  const shown = defaultModelLabel(set?.model ?? null, plan);
  const choices = [
    ...(set ? modelChoices(presetFor(set.provider)).filter(choice => plan?.on || choice.id !== set.model) : []),
    ...claudeCodeChoices(plan).filter(choice => !plan?.on || choice.id !== `claude-code:${plan.model}`),
  ];
  const own = chats.meta?.model ?? null;
  // A choice no longer offered keeps its name (his plan's two by their label)
  if (own && !choices.some(choice => choice.id === own)) choices.push({ id: own, label: claudeCodeLabel(own) ?? own });
  return (
    <div className="chat-top">
      <button
        type="button"
        className="ghost icon chat-top-icon"
        aria-pressed={listOpen}
        aria-label={listOpen ? 'Hide your chats' : 'Show your chats'}
        title={`${listOpen ? 'Hide' : 'Show'} your chats (⌘⇧S)`}
        onClick={onToggleList}>
        <Icon icon={MessagesSquare} size={15} />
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
        {shown || own ? (
          <label
            className="chat-model"
            title={`Model for this chat: ${choices.find(choice => choice.id === own)?.label ?? `${shown ?? 'Settings’ model'}, from Settings`}`}>
            <select
              aria-label="Model for this chat"
              value={own ?? ''}
              onChange={event => void chats.setModel(event.target.value || null)}>
              <option value="">{shown ?? 'Settings’ model'}</option>
              {choices.map(choice => (
                <option key={choice.id} value={choice.id}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          className={`ghost icon chat-top-icon auto-switch${auto ? ' auto-on' : ''}`}
          aria-pressed={auto}
          aria-label={auto ? 'Auto is on' : 'Auto'}
          title={auto ? `Auto is on: Ava goes ahead without asking. ${AUTO_STILL_ASKS}` : AUTO_TIP}
          onClick={() => void chats.setAuto(!auto)}>
          <Icon icon={Zap} size={15} />
        </button>
        <WatchControl chatId={chatId} hasMessages={hasMessages} />
        {onToggleContext ? (
          <button
            type="button"
            className="ghost icon chat-top-icon"
            aria-pressed={contextOpen}
            aria-label={contextOpen ? 'Hide context' : 'Show context'}
            disabled={!hasContext}
            title={
              !hasContext
                ? 'Context shows here once Ava uses something: what she read, people and tasks'
                : contextOpen
                  ? 'Hide context'
                  : 'Show context: what Ava used, people and tasks'
            }
            onClick={onToggleContext}>
            <Icon icon={PanelRight} size={15} />
            {hasContext && !contextOpen ? <span className="chat-top-dot" aria-hidden /> : null}
          </button>
        ) : null}
        <span className="chat-more" ref={moreRef}>
          <button
            type="button"
            className="ghost icon chat-top-icon"
            aria-expanded={moreOpen}
            aria-haspopup="menu"
            aria-label="More"
            title="More"
            onClick={() => setMoreOpen(open => !open)}>
            <Icon icon={Ellipsis} size={15} />
          </button>
          {moreOpen ? (
            <div className="card chat-more-menu" role="menu" tabIndex={-1} onMouseLeave={() => setMoreOpen(false)}>
              {hasMessages ? (
                <button
                  type="button"
                  role="menuitem"
                  className="ghost"
                  disabled={busy || chats.compacting}
                  title="Summarise older messages so Ava reads less (she still shows them all)"
                  onClick={() => {
                    setMoreOpen(false);
                    void chats.compact();
                  }}>
                  {chats.compacting ? 'Compacting…' : 'Compact this chat'}
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                className="ghost"
                onClick={() => {
                  setMoreOpen(false);
                  setKeysOpen(true);
                }}>
                Keyboard shortcuts
              </button>
            </div>
          ) : null}
        </span>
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
