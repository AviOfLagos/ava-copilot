import { describe, expect, it } from 'vitest';
import { inboxTarget, isOpenTargetRequest } from '../targets';

describe('where a notification’s click goes', () => {
  it('a sign-in or a stuck task opens its chat, where the card and Continue are', () => {
    expect(
      inboxTarget({ id: 'system|needs:run-1:login', approval: { requestId: 'thread:t-1', action: 'open_thread' } }),
    ).toEqual({ kind: 'thread', threadId: 't-1' });
  });

  it('any other item opens itself in the Inbox', () => {
    expect(inboxTarget({ id: 'x|1', approval: null })).toEqual({ kind: 'inbox', itemId: 'x|1' });
    expect(inboxTarget({ id: 'x|2', approval: { requestId: 'workflow:abc', action: 'send_email' } })).toEqual({
      kind: 'inbox',
      itemId: 'x|2',
    });
    expect(inboxTarget({ id: 'x|3', approval: { requestId: 'thread:', action: 'open_thread' } })).toEqual({
      kind: 'inbox',
      itemId: 'x|3',
    });
  });

  it('the panel acts only on a well-formed request', () => {
    expect(isOpenTargetRequest({ kind: 'inbox', itemId: 'a', at: 1 })).toBe(true);
    expect(isOpenTargetRequest({ kind: 'panel', at: 1 })).toBe(true);
    expect(isOpenTargetRequest({ kind: 'inbox', itemId: '', at: 1 })).toBe(false);
    expect(isOpenTargetRequest({ kind: 'thread', threadId: 't' })).toBe(false);
    expect(isOpenTargetRequest({ kind: 'tab', at: 1 })).toBe(false);
  });
});
