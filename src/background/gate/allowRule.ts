import { t } from '@extension/i18n';
import { canAllowAlways, permissionRulesStore } from '@extension/storage';
import type { ConfirmRequest, RuleCandidate } from '@extension/storage';
import { Actors, ExecutionState } from '../agent/event/types';
import type { AgentContext } from '../agent/types';
import { createLogger } from '../log';
import type { GateAnswer } from './confirmGate';
import { noteAnswered, noteDeclined, whyNoRule } from './decisions';
import { ruleMayAnswer, ruleMayBeOffered } from './taint';

const logger = createLogger('AllowRule');

/**
 * Asks the user about a request, unless they already allowed this kind of step every time. The one path for a
 * place that has its own card and no page to read a scope from (speaking in a Meet call).
 *
 * - A saved rule answers 'approved' without a card, counts as used, and says so in the chat.
 * - Otherwise the card offers "Allow every time" (only for a kind that may get a rule); an approval that came
 *   with it saves the rule.
 * - A kind that is always asked (money, deleting, access) never gets a rule, whatever a caller sends.
 * - A run that read content from outside (see ./taint) gets no rule either: no answer from one, no offer of one.
 * - A chat started from WhatsApp or by voice is never offered one (see ./origins mayOfferRule).
 * - The rule lasts as long as the user chose on the card: this task, 7 days or always.
 */
export async function askOrAllowed(
  context: AgentContext,
  request: ConfirmRequest,
  candidate: RuleCandidate,
  // A narrower policy than the default for when a rule may answer (one recipient: see ./taint)
  mayAnswer: (context: AgentContext, kind: string) => Promise<boolean> = ruleMayAnswer,
): Promise<GateAnswer> {
  // A repeat of a step (do once) is the user's call every time, so no rule answers it and none is offered
  // A run that read content from outside gets no rule, answering or offered: the card still shows
  const mayKeep =
    !request.repeat && canAllowAlways(candidate.kind, candidate.scope) && (await mayAnswer(context, candidate.kind));
  const rule = mayKeep
    ? await permissionRulesStore.find(candidate.kind, candidate.scope, { taskId: context.taskId }).catch(() => null)
    : null;
  if (rule) {
    await permissionRulesStore.used(rule.id).catch(() => undefined);
    noteAnswered(rule.id, rule.kind);
    await context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, t('gate_allowedByRule', [rule.label]));
    return 'approved';
  }
  noteDeclined(
    candidate.kind,
    await whyNoRule(context, candidate.kind, {
      repeat: !!request.repeat,
      keepable: canAllowAlways(candidate.kind, candidate.scope),
    }),
  );
  const offer = mayKeep && (await ruleMayBeOffered(context));
  const shown: ConfirmRequest = offer ? { ...request, always: candidate } : request;
  const answer = await context.confirmGate.ask(
    shown,
    card => context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_CONFIRM, JSON.stringify(card)),
    context.controller.signal,
  );
  const duration = answer === 'approved' && shown.always ? context.confirmGate.takeAlways(shown.id) : null;
  if (shown.always && duration) {
    await permissionRulesStore
      .allow(shown.always, { duration, taskId: context.taskId })
      .catch(error => logger.warning('Could not save the rule', error));
  }
  return answer;
}
