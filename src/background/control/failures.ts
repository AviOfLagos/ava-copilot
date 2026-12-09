// Why a browser action failed, decided by code (#270).
//
// Before, every failure reached the model as one raw line ("Action error: Failed to click element: <button…>
// Error: …") and the model guessed what it meant. Now each failure gets one reason from a small closed set, read
// from what was thrown (its type first, then the wording of our own errors), never from a model. The reason
// decides whether a retry can help, and the model gets the reason and a short sentence instead of a stack line.
import { NotActionableError } from './actionable';

export const FAILURE_REASONS = [
  /** The element the action names is not on the page (any more). */
  'element_not_found',
  /** The element is there but cannot take the action yet: covered, hidden, disabled or moving. */
  'element_not_ready',
  /** The page went to another address, or reloaded, while the action ran. */
  'navigated_away',
  /** The action, or the page, did not answer in time. */
  'timeout',
  /** A JavaScript dialog blocks the page. */
  'dialog_open',
  /** The model's call was not a valid call of the action. */
  'malformed_args',
  /** The address is not one the agent may open. */
  'not_allowed',
  /** A commit (a send, a submit) may or may not have gone through: never tried again by itself. */
  'uncertain',
  'unknown',
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

// Wording of our own errors and of Puppeteer's, most specific first
const PATTERNS: Array<[FailureReason, RegExp]> = [
  ['uncertain', /may or may not have gone through/i],
  ['dialog_open', /dialog is open|JavaScript dialog/i],
  ['not_allowed', /not allowed|URLNotAllowed/i],
  [
    'navigated_away',
    /Execution context was destroyed|frame (was|got) detached|Navigating frame was detached|Target closed|Session closed|navigat(ed|ion) away/i,
  ],
  ['element_not_ready', /stayed (covered|hidden|disabled)|kept moving|not (visible|clickable|interactable)/i],
  [
    'element_not_found',
    /does not exist|no longer (available|on the page)|not found|no element with index|Could not find|Nothing on the page shows/i,
  ],
  ['timeout', /timed? ?out|Timeout/i],
  ['malformed_args', /invalid_type|Required|Expected .* received|ZodError|InvalidInputError|not exists/i],
];

/** The reason for a failure: the thrown value, or the error text an action returned. */
export function classifyFailure(error: unknown): FailureReason {
  if (error instanceof NotActionableError)
    return error.reason === 'detached' ? 'element_not_found' : 'element_not_ready';
  if (error instanceof Error) {
    if (error.name === 'InvalidInputError') return 'malformed_args';
    if (error.name === 'URLNotAllowedError') return 'not_allowed';
    if (error.name === 'TimeoutError') return 'timeout';
  }
  const whole = error instanceof Error ? error.message : String(error ?? '');
  // "Failed to click element: <button>Page not found</button>. Error: …": the element's own words never pick the reason
  const at = whole.lastIndexOf('Error: ');
  const text = at >= 0 ? whole.slice(at + 'Error: '.length) : whole.replace(/<[^>]*>[^<]*<\/[^>]*>|<[^>]*>/g, '');
  for (const [reason, pattern] of PATTERNS) {
    if (pattern.test(text)) return reason;
  }
  return 'unknown';
}

/** What the model is told a reason means, so it knows what to do next. */
export const REASON_ADVICE: Record<FailureReason, string> = {
  element_not_found: 'the element is not on the page now; read the page state again and pick it anew',
  element_not_ready: 'the element is there but cannot be used yet; deal with what covers or disables it first',
  navigated_away: 'the page changed while acting; read the new page before going on',
  timeout: 'the page did not answer in time',
  dialog_open: 'a dialog blocks the page; answer it with handle_dialog',
  malformed_args: 'the action was called wrongly; check its arguments',
  not_allowed: 'that address may not be opened',
  uncertain: 'it may have gone through: check the page before doing it again',
  unknown: 'the action failed',
};

/**
 * Reasons worth one more try a moment later: the page may simply not have been ready, and the action surely did not
 * happen. Not a timeout: a click that timed out may still have landed, and twice could send something twice.
 */
export const RETRYABLE: ReadonlySet<FailureReason> = new Set(['element_not_found', 'element_not_ready']);

/** How long before that one more try. */
export const RETRY_DELAY_MS = 1500;

/** Actions that do the same thing when run twice, so a retry cannot double anything. */
export const SAFE_TO_RETRY: ReadonlySet<string> = new Set([
  'click_element',
  'hover_element',
  'input_text',
  'scroll',
  'scroll_to_text',
  'get_dropdown_options',
  'select_dropdown_option',
]);

/** How many identical failures (same action, same reason) in one task before the model is told to change course. */
export const BREAKER_LIMIT = 3;

/**
 * Counts failures per task by action and reason. The third identical one trips it: the model is told plainly that
 * this keeps failing the same way, instead of seeing a fourth copy of the same error.
 */
export class FailureBreaker {
  private counts = new Map<string, number>();

  /** Records a failure and returns how many times this action has now failed for this reason. */
  record(action: string, reason: FailureReason): number {
    const key = `${action}:${reason}`;
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return count;
  }

  /** A new task in the same chat starts with no counts. */
  reset(): void {
    this.counts.clear();
  }

  /** A success of an action clears its count: the problem was passing. */
  succeeded(action: string): void {
    for (const key of [...this.counts.keys()]) {
      if (key.startsWith(`${action}:`)) this.counts.delete(key);
    }
  }
}

/** The short line kept in the agent's memory for a failure. */
export function failureLine(reason: FailureReason, error: string, count: number): string {
  const lastLine = (error.trim().split('\n').pop() ?? '').trim();
  const detail = lastLine.length > 200 ? `${lastLine.slice(0, 199)}…` : lastLine;
  if (count >= BREAKER_LIMIT) {
    return `[${reason}] This has now failed ${count} times the same way (${REASON_ADVICE[reason]}). Stop retrying it: try a different approach, another element or another way to reach the goal.`;
  }
  return `[${reason}] ${REASON_ADVICE[reason]}. ${detail}`;
}
