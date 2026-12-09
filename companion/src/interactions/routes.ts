import { DESKTOP_INTERACTIONS_ROUTES, interactionsAnswerRequestSchema } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { Assistant } from '../assistant/loop';

/**
 * His click on a request's card in the window (docs/agent-ui/spec.md §3.1), auth 'desktop'. This route and his typed
 * code are the only ways a request is answered: Ava has no tool that reaches either.
 */
export function interactionsRoutes(deps: { assistant: Pick<Assistant, 'answerInteraction'> }): Route[] {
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
        return json({
          ok: true,
          settled: deps.assistant.answerInteraction(chatId, id, choice, choice === 'deny' ? note : undefined),
        });
      },
    },
  ];
}
