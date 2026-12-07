// "Is this still true?" cards (issue #269): the list and the user's answers, and a weekly Inbox nudge when some wait.
import { z } from 'zod';
import { t } from '@extension/i18n';
import { aboutYouStore, kbSettingsStore, kbStore, removeFact } from '@extension/storage';
import { toAppError } from '@extension/shared';
import { addInboxItem } from '../inbox/store';
import { jobs, registerJobHandler } from '../jobs/runner';
import { createLogger } from '../log';
import { registerCommand, registerRecovery } from '../registry';
import { services } from '../registry/services';
import { openCards } from './check';
import type { CheckAnswers, CheckCard } from './check';

const logger = createLogger('MemoryChecks');

const ANSWERS_KEY = 'memory-check-answers';
const DAY = 86_400_000;
// "Ask me later" puts a card aside this long; "both are true" for good (until one of the facts changes)
const LATER_MS = 30 * DAY;
const FOR_GOOD_MS = 100 * 365 * DAY;
const MAX_ANSWERS = 500;

export const CHECK_JOB = 'memory_checks';
const CHECK_KEY = 'memory:checks:daily';
// After the reflection (07:45), so a fact it confirmed is counted
const CHECK_CRON = '55 7 * * *';

async function answers(): Promise<CheckAnswers> {
  const stored = (await chrome.storage.local.get(ANSWERS_KEY))[ANSWERS_KEY];
  return stored && typeof stored === 'object' ? (stored as CheckAnswers) : {};
}

// Answers are written one at a time, so two quick clicks never lose one
let writing: Promise<unknown> = Promise.resolve();

/** Puts a card aside until `until`; answers whose time passed are dropped, and the newest few hundred kept. */
function putAside(cardId: string, until: number, now: number): Promise<void> {
  const next = writing.then(() => writeAside(cardId, until, now));
  writing = next.catch(() => {});
  return next;
}

async function writeAside(cardId: string, until: number, now: number): Promise<void> {
  const kept = Object.entries({ ...(await answers()), [cardId]: until })
    .filter(([, time]) => time > now)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ANSWERS);
  await chrome.storage.local.set({ [ANSWERS_KEY]: Object.fromEntries(kept) });
}

export async function currentCards(now = Date.now()): Promise<CheckCard[]> {
  const [state, items, settings, answered] = await Promise.all([
    aboutYouStore.getState(),
    kbStore.items(),
    kbSettingsStore.getSettings(),
    answers(),
  ]);
  return openCards({ facts: state.facts, items, answers: answered, now, staleDays: settings.staleDays });
}

export type CheckAnswer = 'still_true' | 'forget' | 'later' | 'keep_older' | 'keep_newer' | 'both';

/** Applies the user's answer to one card. Returns false when the card is no longer waiting (already answered). */
export async function answerCard(cardId: string, answer: CheckAnswer, now = Date.now()): Promise<boolean> {
  const card = (await currentCards(now)).find(item => item.id === cardId);
  if (!card) return false;
  if (answer === 'later') {
    await putAside(card.id, now + LATER_MS, now);
    return true;
  }
  if (card.kind === 'stale') {
    if (answer === 'still_true') return services().kb.markChecked(card.itemId, now);
    if (answer === 'forget') {
      await services().kb.remove(card.itemId);
      return true;
    }
    return false;
  }
  const [older, newer] = card.facts;
  if (answer === 'both') {
    await putAside(card.id, now + FOR_GOOD_MS, now);
    return true;
  }
  const drop = answer === 'keep_newer' ? older.id : answer === 'keep_older' ? newer.id : null;
  if (!drop) return false;
  await aboutYouStore.change(state => ({ state: removeFact(state, drop), result: null }));
  return true;
}

/** One Inbox line a week while cards wait, pointing to Settings › Memory. */
async function nudge(now = Date.now()): Promise<void> {
  const count = (await currentCards(now)).length;
  if (!count) return;
  const week = Math.floor(now / (7 * DAY));
  await addInboxItem({
    source: 'system',
    externalId: `memory-checks:${week}`,
    kind: 'alert',
    title: count === 1 ? t('memory_check_inbox_one') : t('memory_check_inbox_many', [String(count)]),
    body: t('memory_check_inbox_body'),
    links: [{ label: t('memory_check_inbox_link'), url: chrome.runtime.getURL('options.html#memory') }],
    priority: 'low',
    workspaceId: null,
    agentId: null,
  });
}

registerJobHandler(CHECK_JOB, async () => {
  await nudge().catch(error => logger.warning('Could not check memory', toAppError(error).kind));
});

registerRecovery('memory-checks', async () => {
  await jobs.schedule({ kind: CHECK_JOB, key: CHECK_KEY, cron: CHECK_CRON, catchUpMs: 12 * 3600_000 });
});

function command<S extends z.ZodType>(type: string, schema: S, run: (input: z.infer<S>) => Promise<unknown>): void {
  registerCommand(type, schema, async (input, context) => {
    try {
      context.reply({ type: 'memory_ok', requestId: context.requestId, result: await run(input) });
    } catch (error) {
      const appError = toAppError(error);
      logger.warning(`${type} failed (${appError.kind})`);
      context.reply({ type: 'error', requestId: context.requestId, error: appError.message });
    }
  });
}

// The user's click: only extension pages send these
command('memory_checks', z.object({}), async () => ({ cards: await currentCards() }));
command(
  'memory_check_answer',
  z.object({
    cardId: z.string().min(1).max(2000),
    answer: z.enum(['still_true', 'forget', 'later', 'keep_older', 'keep_newer', 'both']),
  }),
  async input => ({ done: await answerCard(input.cardId, input.answer) }),
);
