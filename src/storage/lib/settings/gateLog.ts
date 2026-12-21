import { StorageEnum } from '../base/enums';
import { createStorage } from '../base/base';

/**
 * The gate decision log (#363): why a saved "Allow every time" rule did or did not answer a step. One line per
 * decision with the rule id, its kind, what happened and a reason. It never holds what the step said or sent: no
 * message text, no field values, no page address, no recipient. Settings › Permissions counts it.
 */

export type GateReason =
  // Answered
  | 'rule'
  // Declined: a card was shown instead
  | 'no rule' // nothing saved for this kind and place
  | 'repeat' // a step run again is asked every time
  | 'never-rule kind' // money, deleting, access, or anything that may not get a rule
  | 'tainted' // the chat read outside content
  | 'unknown taint' // the chat could not be read, so it counts as tainted
  | 'fingerprint changed' // the connector's tool is not the one that was allowed
  | 'other account' // the page shows another account than the workspace's
  | 'guessed kind'; // the kind was a guess, not what the page shows

export interface GateDecision {
  at: number;
  // The rule that answered, or null when none did
  ruleId: string | null;
  kind: string;
  outcome: 'answered' | 'declined';
  reason: GateReason;
}

export const GATE_REASONS: readonly GateReason[] = [
  'rule',
  'no rule',
  'repeat',
  'never-rule kind',
  'tainted',
  'unknown taint',
  'fingerprint changed',
  'other account',
  'guessed kind',
];

const MAX_ENTRIES = 300;

const storage = createStorage<{ entries: GateDecision[] }>(
  'gate-decision-log',
  { entries: [] },
  { storageEnum: StorageEnum.Local, liveUpdate: true },
);

// Writes go one after another, so two decisions in the same moment both land
let queue: Promise<unknown> = Promise.resolve();

export const gateLogStore = {
  subscribe: storage.subscribe,
  async list(): Promise<GateDecision[]> {
    return (await storage.get())?.entries ?? [];
  },
  /** Adds one decision. Never throws: a log that fails must not stop a step. */
  record(decision: Omit<GateDecision, 'at'> & { at?: number }): Promise<void> {
    const next = queue.then(async () => {
      const entries = (await storage.get())?.entries ?? [];
      const line: GateDecision = {
        at: decision.at ?? Date.now(),
        ruleId: decision.ruleId,
        kind: decision.kind,
        outcome: decision.outcome,
        reason: decision.reason,
      };
      await storage.set({ entries: [...entries, line].slice(-MAX_ENTRIES) });
    });
    queue = next.catch(() => undefined);
    return queue as Promise<void>;
  },
  async clear(): Promise<void> {
    const next = queue.then(() => storage.set({ entries: [] }));
    queue = next.catch(() => undefined);
    await next;
  },
};

/** How many decisions had each reason, for the counts in Settings. Reasons with none are left out. */
export function countReasons(entries: readonly GateDecision[]): { reason: GateReason; count: number }[] {
  const counts = new Map<GateReason, number>();
  for (const entry of entries) counts.set(entry.reason, (counts.get(entry.reason) ?? 0) + 1);
  return GATE_REASONS.filter(reason => counts.has(reason)).map(reason => ({ reason, count: counts.get(reason)! }));
}
