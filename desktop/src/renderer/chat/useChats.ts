import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  chatsGetReplySchema,
  chatsListReplySchema,
  chatsLiveReplySchema,
  chatsBranchReplySchema,
  chatsOkReplySchema,
  chatsRewindReplySchema,
  DESKTOP_INTERACTIONS_ROUTES,
  interactionsAnswerReplySchema,
  chatsSendReplySchema,
  chatsVoiceReplySchema,
  VOICE_LINES_MAX,
  DESKTOP_CHATS_ROUTES,
  DESKTOP_HELPERS_ROUTES,
  helpersGetReplySchema,
  helpersMessageReplySchema,
  helpersStopReplySchema,
} from '@protocol';
import type {
  ChatAttachment,
  ChatListItem,
  ChatLive,
  ChatView,
  HelperView,
  InteractionView,
  PendingAskView,
  QuestionAnswer,
} from '@protocol';
import { showMacNotice } from '../views/notify';
import { callView } from '../views/ui';
import { CHAT_KEY, chatStorageKey, emptyChat, fromStored, newChatId, newRequests } from '../chat';
import type { ChatState } from '../chat';
import type { HelperActions } from './HelpersCard';
import { helperActive, helperNotices, noticeMemory, noticeWords } from './helpers-text';
import { filingFor, scopeFilter } from './chat-workspace';
import type { ChatScope } from './chat-workspace';

/**
 * The window's side of its chats (docs/desktop-chat-parity.md): the list, opening one, the turn as it streams, Stop,
 * edit and ask again, names, pins, deleting, compacting and a model per chat. The chat's lines stay in App's state, as
 * before; this keeps them in step with what Ava Brain keeps.
 */

// While a turn runs, how often its words are read
const LIVE_MS = 300;
const LIST_MS = 15_000;
// How often a quiet chat with a helper at work is read
const HELPERS_MS = 1500;

// The cards this window draws beyond a permission card, told to Ava Brain with every read
const CARDS: ['question'] = ['question'];

export const requestId = () => `rq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

export type ChatMeta = Pick<ChatView, 'title' | 'pinned' | 'model' | 'summary' | 'auto' | 'workspaceId'>;

const NEW_META: ChatMeta = {
  title: 'New chat',
  pinned: false,
  summary: null,
  model: null,
  auto: false,
  workspaceId: null,
};

export interface Chats {
  list: ChatListItem[];
  query: string;
  setQuery: (query: string) => void;
  // Which chats the list shows (#418): the workspace chosen in the rail, General, or all
  scope: ChatScope;
  setScope: (scope: ChatScope) => void;
  // Where the open chat is filed once its first words go, while it has none (Ava Brain has no record of it yet)
  newIn: string | null;
  meta: ChatMeta | null;
  live: ChatLive | null;
  // The chat last read from Ava Brain since it opened: until then its busy state is not known
  loadedId: string | null;
  asks: PendingAskView[] | null;
  // The chat's requests as Ava Brain keeps them, open and closed; null when it keeps none (an older Ava Brain)
  requests: InteractionView[] | null;
  // His click on a request's card; false when it had closed
  answer: (id: string, decision: 'once' | 'job' | 'always' | 'deny', note?: string) => Promise<boolean>;
  // His answer to a question card, or his skip; false when it had closed or did not fit
  answerQuestion: (id: string, reply: { skip: true } | { skip: false; answers: QuestionAnswer[] }) => Promise<boolean>;
  // The open chat's helpers, at work or ended in the last day (docs/agent-ui/spec.md §3.4)
  helpers: HelperView[];
  helperActions: HelperActions;
  // A plain sentence when something he clicked did not work
  problem: string | null;
  clearProblem: () => void;
  compacting: boolean;
  refresh: () => Promise<void>;
  refreshList: () => void;
  open: (chatId: string) => Promise<void>;
  // A new chat; `workspaceId` files it there (null: General) instead of the workspace on screen
  startNew: (workspaceId?: string | null) => void;
  // His move of a chat to another workspace, or to General (null)
  setWorkspace: (chatId: string, workspaceId: string | null) => Promise<void>;
  send: (text: string, attachments: ChatAttachment[], voice?: boolean) => Promise<{ ok: boolean; message?: string }>;
  // A live conversation's words, kept in the open chat (#434)
  keepVoice: (lines: { role: 'user' | 'assistant'; text: string }[]) => void;
  stop: () => void;
  // The removed message's attachments, to send again with the edit; null when it could not rewind
  rewind: (messageId: number) => Promise<ChatAttachment[] | null>;
  rename: (chatId: string, title: string) => Promise<void>;
  pin: (chatId: string, pinned: boolean) => Promise<void>;
  remove: (chatId: string) => Promise<boolean>;
  // A new chat with this chat's messages up to this one, opened
  branch: (messageId: number) => Promise<void>;
  compact: () => Promise<void>;
  setModel: (model: string | null) => Promise<void>;
  // Auto mode (#211): his switch for this chat
  setAuto: (on: boolean) => Promise<void>;
}

const REMINDED_KEY = 'ava-helper-reminded';
function readReminded(): [string, number][] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(REMINDED_KEY) ?? '[]');
    return Array.isArray(kept)
      ? kept.filter(
          (item): item is [string, number] =>
            Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'number',
        )
      : [];
  } catch {
    return [];
  }
}
function keepReminded(reminded: Map<string, number>): void {
  try {
    localStorage.setItem(REMINDED_KEY, JSON.stringify([...reminded].slice(-50)));
  } catch {
    // No storage: he may be reminded once more after a restart
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : 'Ava Brain did not answer.');

export function useChats(args: {
  chat: ChatState;
  setChat: Dispatch<SetStateAction<ChatState>>;
  // Ava Brain is on: the open chat is kept in step, its turn streams, whichever page he is on (#434)
  active: boolean;
  // The chat page is the one shown: the list is read only then
  shown?: boolean;
  // Set in a chat's own window (#213): that window only ever shows this chat
  windowChat?: string | null;
  // The workspace chosen in the rail (#418), or null when there are none: new chats are filed there
  workspace?: string | null;
}): Chats {
  const { chat, setChat, active, shown: pageShown = true, windowChat = null, workspace = null } = args;
  const [list, setList] = useState<ChatListItem[]>([]);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ChatScope>('here');
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  // Where the chat started by startNew is filed; undefined: the workspace on screen when its first words go
  const filing = useRef<string | null | undefined>(undefined);
  // Chats he opened from the list: kept ones, which a send never files again (only a new chat is filed)
  const opened = useRef(new Set<string>());
  const [meta, setMeta] = useState<ChatMeta | null>(null);
  const [live, setLive] = useState<ChatLive | null>(null);
  // Asks waiting for his click in the open chat, as last read; null before the first read
  const [asks, setAsks] = useState<PendingAskView[] | null>(null);
  const [requests, setRequests] = useState<InteractionView[] | null>(null);
  const [helpers, setHelpers] = useState<HelperView[]>([]);
  const helpersRef = useRef(helpers);
  helpersRef.current = helpers;
  // A request that opened while he was looking elsewhere: one Mac notification each, its click opens the chat
  const noticed = useRef(new Set<string>());
  const noticedFor = useRef<string | null>(null);
  useEffect(() => {
    if (requests === null) return;
    const first = noticedFor.current !== chat.chatId;
    noticedFor.current = chat.chatId;
    for (const request of newRequests(requests, noticed.current, document.hasFocus(), first)) {
      showMacNotice({
        title: 'Ava needs your OK',
        // Fixed words: a notification shows on a locked screen, and a card can name a person or a number
        body: 'Ava asks before she does something. Open the chat to answer.',
        tag: `ask-${request.id}`,
        target: { view: 'chat', id: null },
      });
    }
  }, [requests, chat.chatId]);
  const [problem, setProblem] = useState<string | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const chatRef = useRef(chat);
  const shown = useRef(new Map<string, ChatState['lines']>());
  chatRef.current = chat;

  const listWhole = useRef(false);
  const refreshList = useCallback(() => {
    const filter = scopeFilter(scope, workspace);
    void callView(DESKTOP_CHATS_ROUTES.list, { query, ...filter }, chatsListReplySchema)
      .then(reply => {
        // Only a whole list says which helpers there are: a search or a workspace leaves chats out
        listWhole.current = !query && !('workspace' in filter);
        setList(reply.chats);
      })
      .catch(() => undefined);
  }, [query, scope, workspace]);

  const load = useCallback(
    async (chatId: string) => {
      const reply = await callView(DESKTOP_CHATS_ROUTES.get, { chatId }, chatsGetReplySchema);
      // He moved to another chat while this was read
      if (chatRef.current.chatId !== chatId) return;
      setMeta({
        title: reply.chat.title,
        pinned: reply.chat.pinned,
        model: reply.chat.model,
        summary: reply.chat.summary,
        auto: reply.chat.auto,
        // A chat with no message is not kept yet: it shows where its first words will file it
        workspaceId:
          reply.chat.messages.length || opened.current.has(chatId)
            ? reply.chat.workspaceId
            : filingFor(filing.current, workspaceRef.current),
      });
      setChat(current => (current.chatId === chatId ? fromStored(current, reply.chat) : current));
      setLoadedId(chatId);
      return reply.chat;
    },
    [setChat],
  );

  const refresh = useCallback(async () => {
    await load(chatRef.current.chatId).catch(() => undefined);
  }, [load]);

  // The list: when shown, as he searches, and now and then
  useEffect(() => {
    if (!active || !pageShown) return;
    refreshList();
    const timer = setInterval(refreshList, LIST_MS);
    return () => clearInterval(timer);
  }, [active, pageShown, refreshList]);

  // The chat's kept requests: read when it opens and when a turn ends (while one runs, the live read brings them)
  const requestsRead = useRef(0);
  const readRequests = useCallback(async () => {
    const chatId = chatRef.current.chatId;
    const read = ++requestsRead.current;
    try {
      const reply = await callView(
        DESKTOP_CHATS_ROUTES.live,
        { chatId, version: 0, cards: CARDS },
        chatsLiveReplySchema,
      );
      // A newer read (this one's or the live turn's) already answered: an older reply is not shown over it
      if (chatRef.current.chatId === chatId && read === requestsRead.current) {
        setRequests(reply.interactions ?? null);
        setHelpers(reply.helpers ?? []);
        // A helper's report woke Ava in this chat: follow that turn as any other. Only where a helper was at work,
        // so a turn that is just ending is not taken for a new one
        if (reply.busy && !chatRef.current.working && helpersRef.current.some(helperActive))
          setChat(current => (current.chatId === chatId ? { ...current, working: true } : current));
      }
    } catch {
      // Ava Brain is away: the cards come with the next read
    }
  }, []);

  // The open chat, read from Ava Brain when it opens or Ava Brain comes back
  useEffect(() => {
    if (!active) return;
    void refresh();
    void readRequests();
  }, [active, chat.chatId, refresh, readRequests]);

  // A turn ended (answer, error or Stop): read the chat as kept, with its tool steps, and the list again
  const wasWorking = useRef(chat.working);
  useEffect(() => {
    if (wasWorking.current && !chat.working) {
      setLive(null);
      setAsks([]);
      void refresh();
      void readRequests();
      refreshList();
    }
    wasWorking.current = chat.working;
  }, [chat.working, refresh, refreshList, readRequests]);

  // The turn as it streams
  useEffect(() => {
    if (!chat.working || !active) return;
    let version = 0;
    let stopped = false;
    const chatId = chat.chatId;
    const read = async () => {
      try {
        const reply = await callView(
          DESKTOP_CHATS_ROUTES.live,
          { chatId, version, cards: CARDS },
          chatsLiveReplySchema,
        );
        if (stopped || chatRef.current.chatId !== chatId) return;
        setAsks(reply.asks);
        requestsRead.current += 1;
        setRequests(reply.interactions ?? null);
        setHelpers(reply.helpers ?? []);
        // Ava Brain finished work the window did not send (a compact, a turn from before it opened)
        if (!reply.busy && !chatRef.current.sent) {
          setChat(current => (current.chatId === chatId && !current.sent ? { ...current, working: false } : current));
          return;
        }
        if (!reply.live) return;
        if (reply.live.version !== version) {
          version = reply.live.version;
          setLive(reply.live);
        }
      } catch {
        // The final answer still comes on the reply list
      }
    };
    void read();
    const timer = setInterval(read, LIVE_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [chat.working, chat.chatId, active, setChat]);

  const open = useCallback(
    async (chatId: string) => {
      if (chatId === chatRef.current.chatId) return;
      // A chat window keeps its chat: another one opens in its own window. A chat that has a window of its own is
      // shown there, never in two windows at once (each would read its answers aloud).
      if (windowChat) {
        await window.ava.openChatWindow(chatId);
        return;
      }
      if ((await window.ava.chatWindow(chatId, 'focus').catch(() => ({ ok: false }))).ok) return;
      filing.current = undefined;
      opened.current.add(chatId);
      setLoadedId(null);
      setLive(null);
      setAsks(null);
      setRequests(null);
      setHelpers([]);
      setMeta(null);
      setChat(current => {
        // Lines Ava Brain does not keep (answers from the browser, notes) wait here for when he comes back
        shown.current.set(current.chatId, current.lines);
        const lines = shown.current.get(chatId) ?? [];
        return { ...emptyChat(chatId, current.seq), lines };
      });
      await load(chatId).catch(error => setProblem(message(error)));
    },
    [load, setChat, windowChat],
  );

  const startNew = useCallback(
    (workspaceId?: string | null) => {
      if (windowChat) {
        setProblem('This window keeps one chat. Start a new chat in the main Ava window.');
        return;
      }
      filing.current = workspaceId;
      setLive(null);
      setAsks(null);
      setRequests(null);
      setHelpers([]);
      setMeta(null);
      setChat(current => {
        shown.current.set(current.chatId, current.lines);
        return emptyChat(newChatId(), current.seq);
      });
    },
    [setChat, windowChat],
  );

  const send = useCallback(async (text: string, attachments: ChatAttachment[], voice = false) => {
    const chatId = chatRef.current.chatId;
    const target = filingFor(filing.current, workspaceRef.current);
    const first = !opened.current.has(chatId) && !chatRef.current.lines.some(line => line.mid !== undefined);
    try {
      await callView(
        DESKTOP_CHATS_ROUTES.send,
        {
          requestId: requestId(),
          chatId,
          text,
          attachments,
          ...(voice ? { voice } : {}),
          // Only a new chat is filed (Ava Brain also files only a chat it never kept): an opened one never moves
          ...(first ? { workspaceId: target } : {}),
        },
        chatsSendReplySchema,
      );
      // Its first words filed it: the header shows where, before Ava Brain is read again
      if (first && chatRef.current.chatId === chatId)
        setMeta(current => (current ? { ...current, workspaceId: target } : current));
      return { ok: true };
    } catch (error) {
      return { ok: false, message: message(error) };
    }
  }, []);

  // A live conversation's words (#434): kept in the open chat as said, then shown from what Ava Brain keeps. One at a
  // time and in order, so his words never land after her answer
  const voiceQueue = useRef(Promise.resolve());
  const voiceUnsupported = useRef(false);
  const keepVoice = useCallback(
    (lines: { role: 'user' | 'assistant'; text: string }[]) => {
      const chatId = chatRef.current.chatId;
      // A chat that starts by voice is filed as a typed one is (only a new chat: an opened one never moves)
      const target = filingFor(filing.current, workspaceRef.current);
      const first = !opened.current.has(chatId) && !chatRef.current.lines.some(line => line.mid !== undefined);
      const kept = voiceQueue.current.then(async () => {
        // An older Ava Brain has no place for them: the words stay on screen, and he is not told each turn
        if (voiceUnsupported.current) return;
        // One id for every try: a try whose reply was lost is not kept twice
        const id = requestId();
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await callView(
              DESKTOP_CHATS_ROUTES.voice,
              {
                requestId: id,
                chatId,
                lines: lines.slice(0, VOICE_LINES_MAX),
                ...(first ? { workspaceId: target } : {}),
              },
              chatsVoiceReplySchema,
            );
            if (chatRef.current.chatId === chatId) await load(chatId).catch(() => undefined);
            refreshList();
            return;
          } catch (error) {
            if (message(error).includes('older than the app')) {
              voiceUnsupported.current = true;
              return;
            }
            // Ava Brain is busy or restarting: tried again shortly
            await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
          }
        }
        setProblem('Ava Brain did not keep what was said just now. It is still in the conversation above.');
      });
      voiceQueue.current = kept.catch(() => undefined);
    },
    [load, refreshList],
  );

  const stop = useCallback(() => {
    void callView(DESKTOP_CHATS_ROUTES.stop, { chatId: chatRef.current.chatId }, chatsOkReplySchema).catch(error =>
      setProblem(message(error)),
    );
  }, []);

  const rewind = useCallback(
    async (messageId: number) => {
      try {
        const reply = await callView(
          DESKTOP_CHATS_ROUTES.rewind,
          { requestId: requestId(), chatId: chatRef.current.chatId, messageId },
          chatsRewindReplySchema,
        );
        // What was removed goes from the window too
        setChat(current => ({
          ...current,
          lines: current.lines.filter(line => line.mid === undefined || line.mid < messageId),
        }));
        await refresh();
        return reply.attachments;
      } catch (error) {
        setProblem(message(error));
        return null;
      }
    },
    [refresh, setChat],
  );

  const rename = useCallback(
    async (chatId: string, title: string) => {
      await callView(DESKTOP_CHATS_ROUTES.rename, { requestId: requestId(), chatId, title }, chatsOkReplySchema).catch(
        error => setProblem(message(error)),
      );
      refreshList();
      if (chatId === chatRef.current.chatId) void refresh();
    },
    [refresh, refreshList],
  );

  const pin = useCallback(
    async (chatId: string, pinned: boolean) => {
      await callView(DESKTOP_CHATS_ROUTES.pin, { requestId: requestId(), chatId, pinned }, chatsOkReplySchema).catch(
        error => setProblem(message(error)),
      );
      refreshList();
      if (chatId === chatRef.current.chatId) void refresh();
    },
    [refresh, refreshList],
  );

  const branch = useCallback(
    async (messageId: number) => {
      try {
        const reply = await callView(
          DESKTOP_CHATS_ROUTES.branch,
          { requestId: requestId(), chatId: chatRef.current.chatId, messageId },
          chatsBranchReplySchema,
        );
        refreshList();
        await open(reply.chatId);
      } catch (error) {
        setProblem(message(error));
      }
    },
    [open, refreshList],
  );

  const remove = useCallback(
    async (chatId: string) => {
      try {
        await callView(DESKTOP_CHATS_ROUTES.remove, { requestId: requestId(), chatId }, chatsOkReplySchema);
      } catch (error) {
        setProblem(message(error));
        return false;
      }
      if (chatId === chatRef.current.chatId && !windowChat) startNew();
      // Its own window, and what that window kept, go with it
      localStorage.removeItem(chatStorageKey(CHAT_KEY, chatId));
      void window.ava.chatWindow(chatId, 'close').catch(() => {});
      refreshList();
      return true;
    },
    [refreshList, startNew, windowChat],
  );

  const compact = useCallback(async () => {
    const chatId = chatRef.current.chatId;
    const before = meta?.summary?.at ?? 0;
    setCompacting(true);
    try {
      await callView(DESKTOP_CHATS_ROUTES.compact, { requestId: requestId(), chatId }, chatsOkReplySchema);
      // The summary is written in Ava Brain; read until it is there (a failure comes as a note in the chat)
      for (let i = 0; i < 60; i++) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (chatRef.current.chatId !== chatId) break;
        const view = await load(chatId).catch(() => undefined);
        if (view && !view.busy && (view.summary?.at ?? 0) !== before) break;
        if (view && !view.busy && i > 1) break;
      }
    } catch (error) {
      setProblem(message(error));
    } finally {
      setCompacting(false);
    }
  }, [load, meta?.summary?.at]);

  const setModel = useCallback(async (model: string | null) => {
    await callView(
      DESKTOP_CHATS_ROUTES.model,
      { requestId: requestId(), chatId: chatRef.current.chatId, model },
      chatsOkReplySchema,
    ).catch(error => setProblem(message(error)));
    setMeta(current => (current ? { ...current, model } : { ...NEW_META, model }));
  }, []);

  const setAuto = useCallback(async (on: boolean) => {
    const chatId = chatRef.current.chatId;
    try {
      await callView(DESKTOP_CHATS_ROUTES.auto, { requestId: requestId(), chatId, on }, chatsOkReplySchema);
    } catch (error) {
      setProblem(message(error));
      return;
    }
    // He moved to another chat while this was saved: that chat's switch is its own
    if (chatRef.current.chatId !== chatId) return;
    setMeta(current => (current ? { ...current, auto: on } : { ...NEW_META, auto: on }));
  }, []);

  const setWorkspace = useCallback(
    async (chatId: string, workspaceId: string | null) => {
      try {
        await callView(
          DESKTOP_CHATS_ROUTES.workspace,
          { requestId: requestId(), chatId, workspaceId },
          chatsOkReplySchema,
        );
      } catch (error) {
        setProblem(message(error));
        return;
      }
      if (chatRef.current.chatId === chatId) {
        // A chat with no message yet: its first words keep it where he just put it
        filing.current = workspaceId;
        setMeta(current => (current ? { ...current, workspaceId } : { ...NEW_META, workspaceId }));
      }
      refreshList();
    },
    [refreshList],
  );

  // While a helper works the chat itself is quiet: its requests, its end and its report are read here
  const helpersAtWork = helpers.some(helperActive);
  useEffect(() => {
    if (!active || chat.working || !helpersAtWork) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void readRequests();
    }, HELPERS_MS);
    return () => clearInterval(timer);
  }, [active, chat.working, helpersAtWork, readRequests]);
  // A helper ended or changed: the chat as kept (its message is there now), and the rows under the chats
  const helpersKey = helpers.map(helper => `${helper.id}:${helper.status}`).join(' ');
  const lastHelpersKey = useRef(helpersKey);
  const helpersKeyChat = useRef(chat.chatId);
  useEffect(() => {
    // Another chat was opened: its helpers are not news
    const moved = helpersKeyChat.current !== chat.chatId;
    helpersKeyChat.current = chat.chatId;
    if (lastHelpersKey.current === helpersKey) return;
    lastHelpersKey.current = helpersKey;
    if (moved || !helpersKey) return;
    refreshList();
    if (!chatRef.current.working) void refresh();
  }, [helpersKey, chat.chatId, refresh, refreshList]);

  // Every chat's helpers, from the list: a request that opened, the one reminder, an end
  const helperMemory = useRef(noticeMemory(readReminded()));
  useEffect(() => {
    // Before the first whole list there is nothing to compare with: what already waits is not news
    if (!listWhole.current) return;
    const watching = document.hasFocus() ? chat.chatId : null;
    for (const notice of helperNotices(list, helperMemory.current, Date.now(), watching)) {
      showMacNotice({
        ...noticeWords(notice.kind),
        tag: `helper-${notice.kind}-${notice.helper.id}`,
        target: { view: 'chat', id: notice.chatId },
      });
      // One reminder means one, across restarts of the window too
      if (notice.kind === 'reminder') keepReminded(helperMemory.current.reminded);
    }
  }, [list, chat.chatId]);

  const helperActions = useMemo<HelperActions>(
    () => ({
      read: async id => {
        try {
          return await callView(
            DESKTOP_HELPERS_ROUTES.get,
            { chatId: chatRef.current.chatId, id },
            helpersGetReplySchema,
          );
        } catch {
          return null;
        }
      },
      stop: async id => {
        try {
          await callView(
            DESKTOP_HELPERS_ROUTES.stop,
            { requestId: requestId(), chatId: chatRef.current.chatId, ...(id ? { id } : {}) },
            helpersStopReplySchema,
          );
        } catch (error) {
          setProblem(message(error));
        }
        void readRequests();
      },
      message: async (id, text) => {
        try {
          const reply = await callView(
            DESKTOP_HELPERS_ROUTES.message,
            { requestId: requestId(), chatId: chatRef.current.chatId, id, text },
            helpersMessageReplySchema,
          );
          void readRequests();
          return reply.sent ? null : (reply.note ?? 'That did not reach the helper.');
        } catch (error) {
          return message(error);
        }
      },
    }),
    [readRequests],
  );

  const answer = useCallback(
    async (id: string, decision: 'once' | 'job' | 'always' | 'deny', note?: string) => {
      const chatId = chatRef.current.chatId;
      const reply = await callView(
        DESKTOP_INTERACTIONS_ROUTES.answer,
        { requestId: requestId(), chatId, id, choice: decision, ...(note ? { note } : {}) },
        interactionsAnswerReplySchema,
      );
      void readRequests();
      return reply.settled;
    },
    [readRequests],
  );

  const answerQuestion = useCallback(
    async (id: string, reply: { skip: true } | { skip: false; answers: QuestionAnswer[] }) => {
      const chatId = chatRef.current.chatId;
      const sent = await callView(
        DESKTOP_INTERACTIONS_ROUTES.answerQuestion,
        { requestId: requestId(), chatId, id, skip: reply.skip, answers: reply.skip ? [] : reply.answers },
        interactionsAnswerReplySchema,
      );
      void readRequests();
      return sent.settled;
    },
    [readRequests],
  );

  return {
    branch,
    asks,
    requests,
    answer,
    answerQuestion,
    helpers,
    helperActions,
    list,
    query,
    setQuery,
    scope,
    setScope,
    newIn: filingFor(filing.current, workspace),
    meta,
    live,
    loadedId,
    problem,
    clearProblem: () => setProblem(null),
    compacting,
    refresh,
    refreshList,
    open,
    startNew,
    send,
    keepVoice,
    stop,
    rewind,
    rename,
    pin,
    remove,
    compact,
    setModel,
    setAuto,
    setWorkspace,
  };
}
