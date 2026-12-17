import { DESKTOP_CHATS_ROUTES, chatsListReplySchema, chatsOkReplySchema } from '@protocol';
import type { ChatListItem, MirrorPlaceItem } from '@protocol';
import { MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { when } from '../../chat/ChatList';
import { requestId } from '../../chat/useChats';
import { Icon } from '../../icons';
import { callView, useView } from '../ui';
import { setByWords } from '../workspaces/workspaces-text';

/**
 * His chats with Ava in a workspace, or in General (#418): the chats Ava Brain keeps (each opens), then the browser's
 * own chats the workspace picture lists. In General each Ava Brain chat has "Move to…", his own click.
 */

/** Ava Brain's chats filed in a workspace (an id) or in General (null). */
export function useWorkspaceChats(active: boolean, workspace: string | null) {
  const { loaded, reload } = useView(DESKTOP_CHATS_ROUTES.list, chatsListReplySchema, {
    active,
    everyMs: 15_000,
    body: { workspace },
  });
  return { chats: loaded.state === 'ok' ? loaded.data.chats : null, failed: loaded.state === 'error', reload };
}

export function ChatsPanel({
  chats,
  browser = [],
  failed = false,
  openChat,
  moveTo,
  onMoved,
  emptyLine = 'None here yet.',
}: {
  // null while the first read is on its way
  chats: ChatListItem[] | null;
  // The browser's chats in the workspace picture (they open in the browser, not here)
  browser?: MirrorPlaceItem[];
  failed?: boolean;
  openChat?: (chatId: string) => void;
  // The workspaces a chat can be moved to (General's rows); none: no move
  moveTo?: { id: string; name: string }[];
  onMoved?: () => void;
  emptyLine?: string;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const mine = chats ?? [];
  const move = async (chatId: string, workspaceId: string) => {
    setMoving(chatId);
    setProblem(null);
    try {
      await callView(
        DESKTOP_CHATS_ROUTES.workspace,
        { requestId: requestId(), chatId, workspaceId },
        chatsOkReplySchema,
      );
      onMoved?.();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Ava Brain did not answer.');
    } finally {
      setMoving(null);
    }
  };
  return (
    <section className="wsv-panel" aria-label="Chats">
      <h2>
        <Icon icon={MessageSquare} size={14} />
        Chats
        <span className="wsv-n">{mine.length + browser.length}</span>
      </h2>
      {problem ? <p className="note note-error wsv-none">{problem}</p> : null}
      {mine.length || browser.length ? (
        <ul>
          {mine.map(chat => (
            <li key={chat.id}>
              {openChat ? (
                <button type="button" className="wsv-open" onClick={() => openChat(chat.id)}>
                  <span className="wsv-title">{chat.title}</span>
                </button>
              ) : (
                <span className="wsv-title">{chat.title}</span>
              )}
              <small className="muted">{when(chat.updatedAt)}</small>
              {moveTo?.length ? (
                <select
                  aria-label={`Move ${chat.title} to`}
                  value=""
                  disabled={moving === chat.id}
                  onChange={event => event.target.value && void move(chat.id, event.target.value)}>
                  <option value="">Move to…</option>
                  {moveTo.map(workspace => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </option>
                  ))}
                </select>
              ) : null}
            </li>
          ))}
          {browser.map(item => (
            <li key={`${item.kind}:${item.id}`}>
              <span className="wsv-kind">Browser</span>
              <span className="wsv-title">{item.title || '(untitled)'}</span>
              <small className="muted">{setByWords(item.setBy)}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted wsv-none">
          {failed ? 'Ava Brain could not be read.' : chats === null ? 'Reading…' : emptyLine}
        </p>
      )}
    </section>
  );
}
