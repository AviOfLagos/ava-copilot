import { randomUUID } from 'node:crypto';
import {
  chatIdRequestSchema,
  chatsCompactRequestSchema,
  chatsListRequestSchema,
  chatsLiveRequestSchema,
  chatsModelRequestSchema,
  chatsAutoRequestSchema,
  chatsWorkspaceRequestSchema,
  chatsPinRequestSchema,
  chatsRemoveRequestSchema,
  chatsRenameRequestSchema,
  chatsBranchRequestSchema,
  chatsRewindRequestSchema,
  chatsSendRequestSchema,
  chatsVoiceRequestSchema,
  DESKTOP_CHATS_ROUTES,
  DESKTOP_TEXT_MAX,
} from '@protocol';
import type { InteractionsStore } from '../interactions/store';
import type { Questions } from '../interactions/questions';
import type { Helpers } from '../helpers/manager';
import type { HelperView } from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { Assistant, LateAnswer } from '../assistant/loop';
import { STOPPED_NOTE, plainTurnError, turnErrorFix } from '../assistant/loop';
import type { DesktopChannel } from '../desktop/channel';
import type { AvaStore } from '../assistant/store';
import { defaultTitle } from './store';
import type { Attachment, ChatsStore } from './store';
import type { Activity } from '../activity/record';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', parsed.error.issues[0]?.message ?? 'The request is not valid.');
  return parsed.data;
}

/**
 * The window's chats (docs/desktop-chat-parity.md), auth 'desktop'. Sending goes the way `/desktop/send` does (his
 * "YES <code>" first, then Ava's own loop, else the browser), with attachments; the answer still comes back on the
 * window's reply list, and these routes add the list, the stream, Stop and the rest.
 */
export function chatsRoutes(deps: {
  chats: ChatsStore;
  assistant: Partial<Pick<Assistant, 'chatReady'>> &
    Pick<Assistant, 'ready' | 'approve' | 'answer' | 'stop' | 'busyWith' | 'compact' | 'live' | 'pendingAsks'>;
  channel: DesktopChannel;
  // Where a chat the browser answers is kept, so it is in the list like the others
  store?: Pick<AvaStore, 'add'>;
  // The kept record of each ask and what became of it
  interactions?: Pick<InteractionsStore, 'forChat' | 'deleteChat'>;
  // Told which chat a window that can draw question cards is showing
  questions?: Pick<Questions, 'seen'>;
  // A chat's helpers end with his Stop there, and go with the chat
  helpers?: Pick<Helpers, 'stopAll' | 'deleteChat'>;
  // A chat's helpers as the window shows them
  helperViews?: (chatId: string) => HelperView[];
  // What else is kept for a chat goes with it (the last pictures of its browser tasks)
  onDelete?: (chatId: string) => void;
  // What she did and needs, kept for Tasks, Today and the Inbox when a turn ends (#434)
  activity?: Pick<Activity, 'turnEnded'>;
  // Given the way his words start a turn here, for words that come from elsewhere: his late answer to a parked
  // question card (#434), or a watch's finding
  onTurnStarter?: (start: (chatId: string, text: string, late?: LateAnswer) => void) => void;
  now?: () => number;
}): Route[] {
  const { chats, assistant, channel, store } = deps;
  const now = deps.now ?? Date.now;
  // Chats with a message gone to the browser, and how many answers are still to come
  const withBrowser = new Map<string, number>();
  // One turn of Ava's own model on his words, its answer on the window's reply list and its record kept
  const startTurn = (
    chatId: string,
    text: string,
    attachments: Attachment[] = [],
    voice = false,
    // His late answer to a card (#434): only his own typed words count as written by him
    late?: LateAnswer,
  ) => {
    // Ava's own model answers now: an answer the browser still owes is not waited for
    withBrowser.delete(chatId);
    channel.reply(chatId, 'working', '');
    const startedAt = now();
    // Kept whatever happens to the answer: a record that fails never loses the answer itself
    const ended = (answer: string, failed: boolean) => {
      try {
        if (voice) chats.markVoice(chatId, text, startedAt);
        const last = chats.messages(chatId).at(-1);
        const tools = last?.role === 'assistant' && last.at >= startedAt ? last.tools : [];
        deps.activity?.turnEnded({
          chatId: chatId,
          request: text,
          answer,
          tools,
          failed,
          // Stopped by him: not finished, whatever ran before the stop
          stopped: !failed && answer.includes(STOPPED_NOTE),
          outside: chats.taintedSince(chatId, startedAt),
          workspaceId: chats.meta(chatId).workspaceId,
          startedAt,
          at: now(),
        });
      } catch {
        // The chat still has it all
      }
    };
    assistant
      .answer(chatId, text, undefined, attachments, late)
      .then(answer => {
        ended(answer, false);
        channel.reply(chatId, 'answer', answer.slice(0, DESKTOP_TEXT_MAX));
      })
      .catch(error => {
        ended(plainTurnError(error), true);
        channel.reply(chatId, 'error', plainTurnError(error), turnErrorFix(error));
      });
  };
  deps.onTurnStarter?.((chatId, text, late) => {
    // No model now (it was cleared meanwhile): his words are still kept in the chat
    if (!assistant.ready()) {
      store?.add(chatId, { role: 'user', text, at: now(), tainted: Boolean(late?.tainted) });
      return;
    }
    startTurn(chatId, text, [], false, late);
  });
  channel.onReply((reply, fromBrowser) => {
    // Only the browser's own answers: a model turn, an approval or a compact keeps (or says) its own
    if (!fromBrowser) return;
    const waiting = withBrowser.get(reply.chatId) ?? 0;
    if (!waiting || !store || (reply.kind !== 'answer' && reply.kind !== 'error')) return;
    if (waiting > 1) withBrowser.set(reply.chatId, waiting - 1);
    else withBrowser.delete(reply.chatId);
    // The browser read pages to answer: its words are outside content for any later turn that reads them
    if (reply.kind === 'answer')
      store.add(reply.chatId, { role: 'assistant', text: reply.text, at: reply.at, tainted: true });
  });
  const route = (path: string, name: string, handler: Route['handler'], extra: Partial<Route> = {}): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'desktop',
    rate: 'desktop',
    handler,
    ...extra,
  });
  const idle = (chatId: string) => {
    if (assistant.busyWith(chatId)) fail('unavailable', 'Ava is still answering in this chat. Stop her first.');
  };
  return [
    route(DESKTOP_CHATS_ROUTES.list, 'chats.list', async ({ body }) => {
      const { query, workspace } = parse(chatsListRequestSchema, body);
      const listed = chats.list(query, true, workspace);
      const views = deps.helperViews;
      if (!views) return json({ ok: true, chats: listed });
      return json({
        ok: true,
        chats: listed.map(item => {
          // A read that fails leaves the chat listed without its helpers
          try {
            const helpers = views(item.id);
            return helpers.length ? { ...item, helpers } : item;
          } catch {
            return item;
          }
        }),
      });
    }),
    route(DESKTOP_CHATS_ROUTES.get, 'chats.get', async ({ body }) => {
      const { chatId } = parse(chatIdRequestSchema, body);
      const meta = chats.meta(chatId);
      const messages = chats.messages(chatId);
      const summary = chats.summary(chatId);
      // His first words name the chat, never a helper's
      const first = messages.find(message => message.role === 'user' && !message.from)?.text ?? '';
      return json({
        ok: true,
        chat: {
          id: chatId,
          title: meta.title || defaultTitle(first),
          pinned: meta.pinned,
          model: meta.model,
          auto: chats.auto(chatId),
          workspaceId: meta.workspaceId,
          messages,
          summary: summary ? { upTo: summary.upTo, at: summary.at } : null,
          busy: assistant.busyWith(chatId),
        },
      });
    }),
    route(
      DESKTOP_CHATS_ROUTES.send,
      'chats.send',
      async ({ body }) => {
        const request = parse(chatsSendRequestSchema, body);
        // A new chat is filed in the workspace he started it in, before its first message is kept
        if (request.workspaceId !== undefined) chats.fileNew(request.chatId, request.workspaceId);
        // His "YES <code>" for a waiting send: settled here, not in line behind the turn that asked
        const approval = request.attachments.length ? null : assistant.approve(request.chatId, request.text);
        if (approval) {
          channel.reply(request.chatId, 'answer', approval);
          return json({ ok: true, browserOpen: channel.browserOpen() });
        }
        if (!(assistant.chatReady ? assistant.chatReady(request.chatId) : assistant.ready())) {
          if (request.attachments.length) {
            fail('unavailable', 'Attachments need Ava’s own model on this Mac. Choose one in Settings › Model.');
          }
          channel.send(request.chatId, request.text);
          if (store) {
            store.add(request.chatId, { role: 'user', text: request.text, at: now(), tainted: false });
            withBrowser.set(request.chatId, (withBrowser.get(request.chatId) ?? 0) + 1);
          }
          return json({ ok: true, browserOpen: channel.browserOpen() });
        }
        startTurn(
          request.chatId,
          request.text || 'Have a look at what I attached.',
          request.attachments,
          request.voice,
        );
        return json({ ok: true, browserOpen: channel.browserOpen() });
      },
      { dedupe: true, maxBodyBytes: 520_000 },
    ),
    // A hands-free conversation's words (#434): kept as said, no turn runs for them
    route(
      DESKTOP_CHATS_ROUTES.voice,
      'chats.voice',
      async ({ body }) => {
        const { chatId, lines, workspaceId } = parse(chatsVoiceRequestSchema, body);
        // A conversation that starts by voice is filed where he started it, as a typed one is
        if (workspaceId !== undefined) chats.fileNew(chatId, workspaceId);
        return json({ ok: true, kept: chats.addVoice(chatId, lines, now()) });
      },
      { dedupe: true, maxBodyBytes: 200_000 },
    ),
    route(
      DESKTOP_CHATS_ROUTES.live,
      'chats.live',
      async ({ body }) => {
        const { chatId, version, cards } = parse(chatsLiveRequestSchema, body);
        if (cards?.includes('question')) deps.questions?.seen(chatId);
        const live = assistant.live.get(chatId);
        const busy = assistant.busyWith(chatId);
        // Asks waiting for his click in this chat (docs/desktop-chat-parity.md, PR 2)
        const asks = assistant.pendingAsks(chatId);
        // Unchanged since the window's last read: no parts sent again
        // The same asks as kept records, with what became of the recent ones (docs/agent-ui/spec.md §3.1)
        // A read that fails leaves the window on the plain asks: the stream never stops for it
        let kept: { interactions?: ReturnType<InteractionsStore['forChat']>; helpers?: HelperView[] } = {};
        try {
          if (deps.interactions) kept = { interactions: deps.interactions.forChat(chatId) };
          if (deps.helperViews) kept.helpers = deps.helperViews(chatId);
        } catch {
          kept = {};
        }
        if (live && live.version === version)
          return json({ ok: true, busy, live: { ...live, parts: [] }, asks, ...kept });
        return json({ ok: true, busy, live, asks, ...kept });
      },
      // Read several times a second while a turn streams: the view bucket, so sends never wait behind it
      { rate: 'view' },
    ),
    route(
      DESKTOP_CHATS_ROUTES.stop,
      'chats.stop',
      async ({ body }) => {
        const { chatId } = parse(chatIdRequestSchema, body);
        // A message gone to the browser is no longer waited for: a late answer is not kept
        withBrowser.delete(chatId);
        // His Stop in a chat stops its helpers too: their open requests are withdrawn with them
        const helpers = deps.helpers?.stopAll(chatId) ?? 0;
        return json({ ok: true, stopped: assistant.stop(chatId) + helpers });
      },
      { dedupe: false },
    ),
    route(
      DESKTOP_CHATS_ROUTES.rewind,
      'chats.rewind',
      async ({ body }) => {
        const { chatId, messageId } = parse(chatsRewindRequestSchema, body);
        idle(chatId);
        withBrowser.delete(chatId);
        // The message's attachments go back to the window, so editing it sends them again
        const mine = chats.messages(chatId).some(message => message.id === messageId);
        const attachments = mine ? chats.attachments(messageId) : [];
        return json({ ok: true, removed: chats.rewind(chatId, messageId), attachments });
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_CHATS_ROUTES.branch,
      'chats.branch',
      async ({ body }) => {
        const { chatId, messageId } = parse(chatsBranchRequestSchema, body);
        if (assistant.busyWith(chatId)) fail('unavailable', 'Ava is still answering in this chat. Stop her first.');
        const branchId = `dc_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
        const copied = chats.branch(chatId, messageId, branchId);
        if (!copied) fail('not_found', 'That message is not in this chat any more.');
        return json({ ok: true, chatId: branchId, copied });
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_CHATS_ROUTES.rename,
      'chats.rename',
      async ({ body }) => {
        const { chatId, title } = parse(chatsRenameRequestSchema, body);
        chats.rename(chatId, title);
        return json({ ok: true });
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_CHATS_ROUTES.pin,
      'chats.pin',
      async ({ body }) => {
        const { chatId, pinned } = parse(chatsPinRequestSchema, body);
        chats.pin(chatId, pinned);
        return json({ ok: true });
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_CHATS_ROUTES.remove,
      'chats.delete',
      async ({ body }) => {
        const { chatId } = parse(chatsRemoveRequestSchema, body);
        idle(chatId);
        withBrowser.delete(chatId);
        deps.helpers?.deleteChat(chatId);
        chats.delete(chatId);
        deps.interactions?.deleteChat(chatId);
        deps.onDelete?.(chatId);
        return json({ ok: true });
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_CHATS_ROUTES.compact,
      'chats.compact',
      async ({ body }) => {
        const { chatId } = parse(chatsCompactRequestSchema, body);
        idle(chatId);
        // A summary takes longer than the window waits for a reply: it reads the chat again to see it done
        void assistant.compact(chatId).catch(error => channel.reply(chatId, 'error', plainTurnError(error)));
        return json({ ok: true });
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_CHATS_ROUTES.model,
      'chats.model',
      async ({ body }) => {
        const { chatId, model } = parse(chatsModelRequestSchema, body);
        chats.setModel(chatId, model);
        return json({ ok: true, id: `cm_${randomUUID()}` });
      },
      { dedupe: true },
    ),
    // Auto mode (#211): his switch in the window, the only writer. A turn already running keeps what it started with
    route(
      DESKTOP_CHATS_ROUTES.auto,
      'chats.auto',
      async ({ body }) => {
        const { chatId, on } = parse(chatsAutoRequestSchema, body);
        chats.setAuto(chatId, on);
        return json({ ok: true, id: `ca_${randomUUID()}` });
      },
      { dedupe: true },
    ),
    // His move of a chat to another workspace, or to General (#418): his click in the window, nothing else
    route(
      DESKTOP_CHATS_ROUTES.workspace,
      'chats.workspace',
      async ({ body }) => {
        const { chatId, workspaceId } = parse(chatsWorkspaceRequestSchema, body);
        chats.setWorkspace(chatId, workspaceId);
        return json({ ok: true });
      },
      { dedupe: true },
    ),
  ];
}
