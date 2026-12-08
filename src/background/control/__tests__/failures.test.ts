import { describe, expect, it } from 'vitest';
import { NotActionableError } from '../actionable';
import { BREAKER_LIMIT, FailureBreaker, RETRYABLE, SAFE_TO_RETRY, classifyFailure, failureLine } from '../failures';

class Named extends Error {
  constructor(name: string, message = '') {
    super(message);
    this.name = name;
  }
}

describe('classifying a failed browser action', () => {
  it.each([
    [new NotActionableError('covered', 'The element stayed covered by <div> for 5.0 s.'), 'element_not_ready'],
    [new NotActionableError('detached', 'The element was removed from the page.'), 'element_not_found'],
    [new Named('InvalidInputError', 'index: Expected number, received string'), 'malformed_args'],
    [new Named('URLNotAllowedError', 'x'), 'not_allowed'],
    [new Named('TimeoutError', 'Waiting failed'), 'timeout'],
    ['Element with index 7 does not exist - retry or use alternative actions', 'element_not_found'],
    ['Element no longer available with index 7 - most likely the page changed', 'element_not_found'],
    ['Failed to click element: <button>. Error: Execution context was destroyed', 'navigated_away'],
    ['Failed to click element: <button>. Error: Click timeout', 'timeout'],
    ['The click may or may not have gone through (Click timeout). It was not tried a second time.', 'uncertain'],
    ['A JavaScript dialog is open on the page: answer it with handle_dialog first.', 'dialog_open'],
    ['Action frobnicate not exists', 'malformed_args'],
    ['Something odd', 'unknown'],
  ])('%s → %s', (error, reason) => {
    expect(classifyFailure(error)).toBe(reason);
  });
});

describe('the per-task breaker', () => {
  it('trips on the third identical failure and says to change course', () => {
    const breaker = new FailureBreaker();
    expect(breaker.record('click_element', 'element_not_ready')).toBe(1);
    expect(breaker.record('click_element', 'timeout')).toBe(1);
    expect(breaker.record('click_element', 'element_not_ready')).toBe(2);
    const third = breaker.record('click_element', 'element_not_ready');
    expect(third).toBe(BREAKER_LIMIT);
    expect(failureLine('element_not_ready', 'covered', third)).toMatch(
      /failed 3 times the same way.*different approach/,
    );
  });

  it('forgets an action that then succeeds', () => {
    const breaker = new FailureBreaker();
    breaker.record('input_text', 'element_not_found');
    breaker.record('input_text', 'element_not_found');
    breaker.succeeded('input_text');
    expect(breaker.record('input_text', 'element_not_found')).toBe(1);
  });

  it('keeps a short line with the reason first', () => {
    const line = failureLine('timeout', `stack\nFailed to click: ${'x'.repeat(400)}`, 1);
    expect(line.startsWith('[timeout] the page did not answer in time. Failed to click:')).toBe(true);
    expect(line.length).toBeLessThan(300);
  });
});

describe('what is tried again by itself', () => {
  it('retries only failures where the action surely did not happen', () => {
    expect(RETRYABLE.has('element_not_found')).toBe(true);
    expect(RETRYABLE.has('element_not_ready')).toBe(true);
    // A click that timed out may have landed: twice could send twice
    expect(RETRYABLE.has('timeout')).toBe(false);
    expect(RETRYABLE.has('uncertain')).toBe(false);
    expect(SAFE_TO_RETRY.has('go_to_url')).toBe(false);
  });
});

describe('the element never picks the reason', () => {
  it('reads the error after "Error: ", not the element text', () => {
    expect(classifyFailure('Failed to click element: <button>Page not found</button>. Error: Click timeout')).toBe(
      'timeout',
    );
    expect(classifyFailure('Failed to click <a>Not clickable</a>')).toBe('unknown');
  });

  it('a new task starts with no counts', () => {
    const breaker = new FailureBreaker();
    breaker.record('click_element', 'element_not_ready');
    breaker.reset();
    expect(breaker.record('click_element', 'element_not_ready')).toBe(1);
    expect(SAFE_TO_RETRY.has('drag_and_drop')).toBe(false);
  });
});
