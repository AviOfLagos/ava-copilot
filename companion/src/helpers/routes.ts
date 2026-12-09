import {
  DESKTOP_HELPERS_ROUTES,
  helpersGetRequestSchema,
  helpersMessageRequestSchema,
  helpersStopRequestSchema,
} from '@protocol';
import type { AvaStore } from '../assistant/store';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { Helpers } from './manager';
import { helperView } from './view';

/**
 * What he does with a helper from the window (docs/agent-ui/spec.md §3.4), auth 'desktop': open it, stop it, write to
 * it. Nothing here answers a helper's request: that is the request's own card.
 */
export function helpersRoutes(deps: {
  helpers: Pick<Helpers, 'forChat' | 'stop' | 'stopAll' | 'message'>;
  store: Pick<AvaStore, 'history'>;
  // The ids of the chat's helpers with a request waiting for him
  waiting: (chatId: string) => ReadonlyMap<string, number>;
}): Route[] {
  const mine = (chatId: string, id: string) => {
    const helper = deps.helpers.forChat(chatId).find(item => item.id === id);
    if (!helper) fail('not_found', 'That helper is not in this chat.');
    return helper!;
  };
  const route = (path: string, name: string, handler: Route['handler'], extra: Partial<Route> = {}): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'desktop',
    rate: 'desktop',
    handler,
    ...extra,
  });
  return [
    route(
      DESKTOP_HELPERS_ROUTES.get,
      'helpers.get',
      async ({ body }) => {
        const parsed = helpersGetRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', parsed.error.issues[0]?.message ?? 'The request is not valid.');
        const { chatId, id } = parsed.data;
        const helper = mine(chatId, id);
        return json({
          ok: true,
          helper: helperView(helper, deps.waiting(chatId).get(id) ?? null),
          job: helper.job,
          report: helper.report,
          // Its own short history: what it was told and what it answered
          messages: deps.store.history(`hp:${id}`, 40).map(message => ({
            role: message.role === 'user' ? ('chat' as const) : ('helper' as const),
            text: message.text,
            at: message.at,
          })),
        });
      },
      { rate: 'view' },
    ),
    route(
      DESKTOP_HELPERS_ROUTES.stop,
      'helpers.stop',
      async ({ body }) => {
        const parsed = helpersStopRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', parsed.error.issues[0]?.message ?? 'The request is not valid.');
        const { chatId, id } = parsed.data;
        if (!id) return json({ ok: true, stopped: deps.helpers.stopAll(chatId) });
        mine(chatId, id);
        return json({ ok: true, stopped: deps.helpers.stop(id) ? 1 : 0 });
      },
      { dedupe: true },
    ),
    route(
      DESKTOP_HELPERS_ROUTES.message,
      'helpers.message',
      async ({ body }) => {
        const parsed = helpersMessageRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', parsed.error.issues[0]?.message ?? 'The request is not valid.');
        const { chatId, id, text } = parsed.data;
        mine(chatId, id);
        // His own words, typed in the window: the addresses in them are his
        const sent = deps.helpers.message(chatId, id, text, { userText: text });
        return json(sent.ok ? { ok: true, sent: true, note: null } : { ok: true, sent: false, note: sent.answer });
      },
      { dedupe: true },
    ),
  ];
}
