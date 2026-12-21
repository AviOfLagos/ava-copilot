import { gateLogStore } from '@extension/storage';
import type { GateReason } from '@extension/storage';
import type { AgentContext } from '../agent/types';
import { ruleVerdict } from './taint';

/**
 * Notes in the gate decision log (#363) whether a saved rule answered a step, and if not, why. Only the rule id,
 * the kind and the reason are written: never what the step said, sent or where. A failure to write is swallowed.
 */
export function noteAnswered(ruleId: string, kind: string): void {
  void gateLogStore.record({ ruleId, kind, outcome: 'answered', reason: 'rule' }).catch(() => undefined);
}

export function noteDeclined(kind: string, reason: GateReason): void {
  void gateLogStore.record({ ruleId: null, kind, outcome: 'declined', reason }).catch(() => undefined);
}

/**
 * The reason a card was shown with no rule answering, in the order the gate checks. `mayKeepKind` is whether the
 * kind may get a rule at all; `fingerprintChanged` is for a connector tool whose saved rule names another version.
 */
export async function whyNoRule(
  context: Pick<AgentContext, 'taskId'> & { tainted?: boolean },
  kind: string,
  facts: {
    repeat?: boolean;
    otherAccount?: boolean;
    keepable: boolean;
    guessed?: boolean;
    fingerprintChanged?: boolean;
  },
): Promise<GateReason> {
  if (facts.repeat) return 'repeat';
  if (facts.otherAccount) return 'other account';
  if (!facts.keepable) return 'never-rule kind';
  if (facts.guessed) return 'guessed kind';
  const verdict = await ruleVerdict(context, kind);
  if (verdict === 'tainted') return 'tainted';
  if (verdict === 'unknown') return 'unknown taint';
  return facts.fingerprintChanged ? 'fingerprint changed' : 'no rule';
}

/** The kinds a page step may get a rule for (the rest are always asked). */
export const PAGE_RULE_KINDS: readonly string[] = ['send', 'publish', 'submit'];

/** Works out why no rule answered and logs it. Never throws: a log must not stop the card from showing. */
export async function noteNoRule(
  context: Pick<AgentContext, 'taskId'> & { tainted?: boolean },
  kind: string,
  facts: Parameters<typeof whyNoRule>[2],
): Promise<void> {
  try {
    noteDeclined(kind, await whyNoRule(context, kind, facts));
  } catch {
    // Not logged
  }
}
