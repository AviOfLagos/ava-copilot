/**
 * Whether a connector's tool may run without his yes each time. Plain code, never a model.
 *
 * A tool always asks first ("destructive") when any of these holds:
 * - he marked it "Always ask";
 * - the service flags it `requires_confirmation` (in its annotations or `_meta`);
 * - its annotations say `destructiveHint: true`, or do not say `readOnlyHint: true`;
 * - its name or title says it sends, publishes, deletes or the like.
 *
 * Every rule can only add an ask. What a service says about a tool (its description above all) is never read here: a
 * description is the service's own words and may be written to talk Ava out of asking. A `readOnlyHint` never lifts
 * an ask the name or his mark put there.
 */

// Words in a tool's name that act on the world for him: sending, publishing, removing, paying, sharing
const RISKY_WORDS = new Set([
  'send',
  'reply',
  'forward',
  'publish',
  'post',
  'tweet',
  'share',
  'invite',
  'notify',
  'broadcast',
  'delete',
  'remove',
  'destroy',
  'drop',
  'purge',
  'trash',
  'erase',
  'wipe',
  'archive',
  'revoke',
  'cancel',
  'unsubscribe',
  'pay',
  'transfer',
  'refund',
  'charge',
  'buy',
  'purchase',
  'submit',
  'deploy',
  'merge',
  'schedule',
  'grant',
  'kick',
  'ban',
  'execute',
  'update',
  'create',
  'write',
  'edit',
  'move',
  'comment',
  'upload',
  'push',
  'commit',
  'approve',
  'accept',
  'set',
  'add',
  'insert',
  'modify',
  'rename',
  'assign',
  'mark',
]);
// Also found inside a name written together (`sendmail`, `bulkdelete`): long enough to say little else
const RISKY_INSIDE = [...RISKY_WORDS].filter(
  word => word.length >= 5 || ['send', 'post', 'drop', 'wipe'].includes(word),
);

export interface RiskInput {
  name: string;
  title?: string | null;
  annotations?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
}

export interface Risk {
  destructive: boolean;
  why: string[];
}

/** `sendEmail`, `send-email`, `send_email` → ['send', 'email']. */
export function wordsOf(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const flagged = (record: Record<string, unknown> | null | undefined) =>
  Boolean(record) && (record!.requires_confirmation === true || record!.requiresConfirmation === true);

export function riskOf(tool: RiskInput, markedByHim: boolean): Risk {
  const why: string[] = [];
  if (markedByHim) why.push('You set it to always ask.');
  if (flagged(tool.annotations) || flagged(tool.meta)) why.push('The service says it needs your confirmation.');
  const annotations = tool.annotations ?? {};
  if (annotations.destructiveHint === true) why.push('The service says it may change or delete things.');
  else if (annotations.readOnlyHint !== true) why.push('The service does not say it only reads.');
  const words = [...wordsOf(tool.name), ...wordsOf(tool.title ?? '')];
  const together = words.join('');
  const risky = words.find(word => RISKY_WORDS.has(word)) ?? RISKY_INSIDE.find(word => together.includes(word)) ?? null;
  if (risky) why.push(`Its name says it may ${risky}.`);
  return { destructive: why.length > 0, why };
}
