import { randomUUID } from 'node:crypto';
import {
  DESKTOP_ROUTES,
  DESKTOP_TEXT_MAX,
  desktopAckRequestSchema,
  desktopMessagesRequestSchema,
  desktopReplyRequestSchema,
  desktopSendRequestSchema,
} from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { WhatsAppService } from '../whatsapp/service';
import { plainTurnError, turnErrorFix } from '../assistant/loop';
import type { DesktopChannel } from './channel';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

/**
 * The desktop app's routes (auth 'desktop': the desktop token, no Origin) and the extension's two (auth 'api').
 */
export function desktopRoutes(deps: {
  channel: DesktopChannel;
  whatsapp: Pick<WhatsAppService, 'status'>;
  version: string;
  startedAt: number;
  now: () => number;
  // Ava's own loop (D7a): when it is ready the window's words are answered here, browser open or not
  assistant?: {
    ready(): boolean;
    // A window chat can be answered here (Settings' model, or his Claude Code plan)
    chatReady?(chatId?: string): boolean;
    approve(conversation: string, text: string): string | null;
    answer(conversation: string, text: string): Promise<string>;
  };
  // Work Ava Brain has in hand (#434): turns running or in line, helpers at work, jobs running. The Mac app keeps
  // the Mac from sleeping while this is above 0
  working?: () => number;
}): Route[] {
  const { channel } = deps;
  const answerHere = (chatId: string, text: string) => {
    channel.reply(chatId, 'working', '');
    deps
      .assistant!.answer(chatId, text)
      .then(answer => channel.reply(chatId, 'answer', answer.slice(0, DESKTOP_TEXT_MAX)))
      .catch(error => channel.reply(chatId, 'error', plainTurnError(error), turnErrorFix(error)));
  };
  return [
    {
      method: 'POST',
      path: DESKTOP_ROUTES.status,
      name: 'desktop.status',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        return json({
          ok: true,
          version: deps.version,
          uptimeMs: deps.now() - deps.startedAt,
          browserOpen: channel.browserOpen(),
          whatsapp: deps.whatsapp.status().state,
          queued: channel.queued,
          ...(deps.working ? { working: deps.working() } : {}),
          lastSeq: channel.lastSeq,
          assistant: deps.assistant ? { ready: deps.assistant.chatReady?.() ?? deps.assistant.ready() } : undefined,
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.send,
      name: 'desktop.send',
      auth: 'desktop',
      rate: 'desktop',
      dedupe: true,
      async handler({ body }) {
        const request = parse(desktopSendRequestSchema, body);
        // His "YES <code>" for a waiting send: settled here, not in line behind the turn that asked
        const approval = deps.assistant?.approve(request.chatId, request.text) ?? null;
        if (approval) {
          channel.reply(request.chatId, 'answer', approval);
          return json({ ok: true, id: `dm_here_${randomUUID()}`, browserOpen: channel.browserOpen() });
        }
        if (deps.assistant && (deps.assistant.chatReady?.(request.chatId) ?? deps.assistant.ready())) {
          answerHere(request.chatId, request.text);
          return json({ ok: true, id: `dm_here_${randomUUID()}`, browserOpen: channel.browserOpen() });
        }
        const message = channel.send(request.chatId, request.text);
        return json({ ok: true, id: message.id, browserOpen: channel.browserOpen() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.messages,
      name: 'desktop.messages',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const { after } = parse(desktopMessagesRequestSchema, body);
        return json({
          ok: true,
          replies: channel.repliesAfter(after),
          browserOpen: channel.browserOpen(),
          lastSeq: channel.lastSeq,
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.inbox,
      name: 'desktop.inbox',
      auth: 'api',
      rate: 'desktop',
      async handler() {
        return json({ ok: true, messages: channel.pending() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.ack,
      name: 'desktop.ack',
      auth: 'api',
      rate: 'desktop',
      async handler({ body }) {
        channel.ack(parse(desktopAckRequestSchema, body).ids);
        return json({ ok: true });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.reply,
      name: 'desktop.reply',
      auth: 'api',
      rate: 'desktop',
      dedupe: true,
      async handler({ body }) {
        const request = parse(desktopReplyRequestSchema, body);
        const reply = channel.reply(request.chatId, request.kind, request.text, undefined, true);
        return json({ ok: true, seq: reply.seq });
      },
    },
  ];
}
