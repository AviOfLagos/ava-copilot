import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestNotice } from '../chat/request-notice';
import { keysNotice, newKeysAsks } from '../keys-notice';
import { SAY_NOTICE_EVENT, isSayNotice, sayWhenAway } from '../views/notify';
import { isTarget, parseTarget } from '../../shared/targets';

const approval = (canAlways: boolean) =>
  ({
    kind: 'approval' as const,
    origin: { kind: 'chat' as const },
    approval: { action: 'Send an email to Jordan about 4821', code: '1234', canAlways },
  }) as Parameters<typeof requestNotice>[0];

describe('requestNotice', () => {
  it('says Ava needs his OK and which buttons he will find, never what the card names', () => {
    const words = requestNotice(approval(true));
    expect(words.title).toBe('Ava needs your OK');
    expect(words.body).toContain('Allow once, allow every time, or decline');
    expect(words.say).toContain('Click the alert on your screen');
    expect(`${words.title} ${words.body} ${words.say}`).not.toMatch(/Jordan|4821|1234/);
  });
  it('offers no "every time" when the request cannot be allowed always', () => {
    expect(requestNotice(approval(false)).body).toContain('Allow or decline');
  });
  it('tells a question and a take-over apart', () => {
    const base = { origin: { kind: 'chat' as const } };
    expect(requestNotice({ ...base, kind: 'question' } as Parameters<typeof requestNotice>[0]).title).toBe(
      'Ava has a question for you',
    );
    expect(requestNotice({ ...base, kind: 'handover' } as Parameters<typeof requestNotice>[0]).title).toBe(
      'Ava needs you to take over a step',
    );
  });
  it('says when a helper asks', () => {
    const words = requestNotice({ ...approval(false), origin: { kind: 'helper' } });
    expect(words.title).toBe('One of Ava’s helpers needs your OK');
  });
});

describe('keysNotice', () => {
  const ask = { id: 'ka_1', agent: 'Claude Code', purpose: 'Sign in to Vercel.' };
  it('names the agent and what it is for, and opens Ava Keys', () => {
    const notice = keysNotice(ask);
    expect(notice.title).toBe('Claude Code needs you');
    expect(notice.body).toBe('Sign in to Vercel. Click to see the steps.');
    expect(notice.say).toBe(
      'Claude Code needs you: Sign in to Vercel. Click the alert on your screen to see the steps.',
    );
    expect(notice.target).toEqual({ view: 'keys', id: null });
    expect(notice.tag).toBe('keys-ka_1');
  });
  it('announces each ask once, and none while Ava Keys is in front', () => {
    const told = new Set<string>();
    expect(newKeysAsks([ask], told, false)).toEqual([ask]);
    expect(newKeysAsks([ask], told, false)).toEqual([]);
    const other = { ...ask, id: 'ka_2' };
    expect(newKeysAsks([ask, other], told, true)).toEqual([]);
    expect(newKeysAsks([ask, other], told, false)).toEqual([]);
  });
});

describe('sayWhenAway', () => {
  afterEach(() => vi.unstubAllGlobals());
  const listen = () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal(
      'CustomEvent',
      class {
        constructor(
          public type: string,
          public init: { detail: unknown },
        ) {}
      },
    );
    return dispatchEvent;
  };
  it('asks for the line to be said only while he is away from the window', () => {
    const dispatchEvent = listen();
    expect(sayWhenAway({ tag: 'keys-1', say: 'Claude Code needs you.' }, true)).toBe(false);
    expect(dispatchEvent).not.toHaveBeenCalled();
    expect(sayWhenAway({ tag: 'keys-1', say: 'Claude Code needs you.' }, false)).toBe(true);
    const event = dispatchEvent.mock.calls[0][0] as { type: string; init: { detail: unknown } };
    expect(event.type).toBe(SAY_NOTICE_EVENT);
    expect(event.init.detail).toEqual({ id: 'keys-1', words: 'Claude Code needs you.' });
  });
  it('says nothing for a notice with no line', () => {
    const dispatchEvent = listen();
    expect(sayWhenAway({ tag: 'inbox-1' }, false)).toBe(false);
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
  it('only takes a well formed line', () => {
    expect(isSayNotice({ id: 'a', words: 'Hello' })).toBe(true);
    expect(isSayNotice({ id: 'a', words: '  ' })).toBe(false);
    expect(isSayNotice({ words: 'Hello' })).toBe(false);
    expect(isSayNotice(null)).toBe(false);
  });
});

describe('the keys target', () => {
  it('is a place only Ava’s own notification can open, never an ava:// link', () => {
    expect(isTarget({ view: 'keys', id: null })).toBe(true);
    expect(isTarget({ view: 'keys', id: 'x' })).toBe(false);
    expect(parseTarget('ava://keys')).toBeNull();
    expect(parseTarget('ava://keys/anything')).toBeNull();
  });
});
