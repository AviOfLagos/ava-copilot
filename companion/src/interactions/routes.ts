import {
  DESKTOP_INTERACTIONS_ROUTES,
  INTERACTIONS_WAITING_SHOWN,
  interactionsAnswerQuestionRequestSchema,
  interactionsAnswerRequestSchema,
} from '@protocol';
import type { BrowserRequests } from './browser';
import type { Questions } from './questions';
import type { InteractionsStore } from './store';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { Assistant } from '../assistant/loop';

/**
 * His click on a request's card in the window (docs/agent-ui/spec.md §3.1), auth 'desktop'. This route and his typed
 * code are the only ways a request is answered: Ava has no tool that reaches either.
 */
export function interactionsRoutes(deps: {
  assistant: Pick<Assistant, 'answerInteraction'>;
  questions?: Pick<Questions, 'answer'>;
  // A browser step's card: the extension owns it, his click is only passed on
  browserRequests?: Pick<BrowserRequests, 'owns' | 'answer'>;
  // Home's "Waiting for you": the records, and each chat's name. Read-only
  interactions?: Pick<InteractionsStore, 'waiting'>;
  chatTitle?: (chatId: string) => string | null;
}): Route[] {
  return [
    {
      method: 'POST',
      path: DESKTOP_INTERACTIONS_ROUTES.answer,
      name: 'interactions.answer',
      auth: 'desktop',
      // His click reaches Ava at once, whatever else the window is reading
      rate: 'desktop',
      dedupe: true,
      handler: async ({ body }) => {
        const parsed = interactionsAnswerRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', parsed.error.issues[0]?.message ?? 'The request is not valid.');
        const { chatId, id, choice, note } = parsed.data;
        if (deps.browserRequests?.owns(id)) {
          // Once, or no: a browser step is never allowed "always" or "for this job" from here
          if (choice !== 'once' && choice !== 'deny') return json({ ok: true, settled: false });
          return json({ ok: true, settled: deps.browserRequests.answer(chatId, id, choice === 'once') });
        }
        return json({
          ok: true,
          settled: deps.assistant.answerInteraction(chatId, id, choice, note || undefined),
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_INTERACTIONS_ROUTES.answerQuestion,
      name: 'interactions.answerQuestion',
      auth: 'desktop',
      rate: 'desktop',
      dedupe: true,
      handler: async ({ body }) => {
        const parsed = interactionsAnswerQuestionRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', parsed.error.issues[0]?.message ?? 'The request is not valid.');
        const { chatId, id, skip, answers } = parsed.data;
        return json({
          ok: true,
          settled: deps.questions?.answer(chatId, id, skip ? { skip: true } : { skip: false, answers }) ?? false,
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_INTERACTIONS_ROUTES.waiting,
      name: 'interactions.waiting',
      auth: 'desktop',
      rate: 'read',
      handler: async () => {
        const { total, items } = deps.interactions?.waiting(INTERACTIONS_WAITING_SHOWN) ?? { total: 0, items: [] };
        return json({
          ok: true,
          total,
          items: items.map(item => ({ ...item, chatTitle: deps.chatTitle?.(item.chatId)?.slice(0, 200) || null })),
        });
      },
    },
  ];
}
