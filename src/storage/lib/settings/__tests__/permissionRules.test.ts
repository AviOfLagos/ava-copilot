import { beforeEach, describe, expect, it, vi } from 'vitest';

// base.ts reads globalThis.chrome when it is imported, so the mock must exist before the import
vi.hoisted(() => {
  const data: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in data).map(k => [k, data[k]])),
        set: async (items: Record<string, unknown>) => Object.assign(data, items),
        onChanged: { addListener: () => undefined },
      },
    },
  });
});

const {
  canAllowAlways,
  meetSpeakScope,
  pageScope,
  permissionRulesStore,
  ruleDurationOf,
  ruleState,
  sendScope,
  teamScope,
  toolScope,
} = await import('../permissionRules');

const GMAIL = 'mail.google.com/mail/u/0';
const toBob = sendScope(GMAIL, ['bob@example.com'], 'ws1');

describe('pageScope', () => {
  it('is the host and the first path segment', () => {
    expect(pageScope('https://app.example.com/crm/leads/42')).toBe('app.example.com/crm');
    expect(pageScope('https://Example.com/')).toBe('example.com');
  });

  it('is one document or account on hosts of shared documents', () => {
    expect(pageScope('https://docs.google.com/spreadsheets/d/abc/edit#gid=0')).toBe(
      'docs.google.com/spreadsheets/d/abc',
    );
    expect(pageScope('https://docs.google.com/forms/d/xyz/viewform')).toBe('docs.google.com/forms/d/xyz');
    expect(pageScope('https://mail.google.com/mail/u/0/#inbox')).toBe('mail.google.com/mail/u/0');
    expect(pageScope('https://mail.google.com/mail/u/1/#inbox')).not.toBe(
      pageScope('https://mail.google.com/mail/u/0/'),
    );
  });

  it('is empty for addresses a rule cannot name', () => {
    expect(pageScope('http://example.com/app')).toBe('');
    expect(pageScope('chrome://settings')).toBe('');
    expect(pageScope('not a url')).toBe('');
  });
});

describe('canAllowAlways', () => {
  it('never covers paying, deleting or giving access', () => {
    expect(['publish', 'submit', 'tool'].every(kind => canAllowAlways(kind))).toBe(true);
    expect(canAllowAlways('send', toBob)).toBe(true);
    expect(['purchase', 'delete', 'permission', 'login', 'captcha'].some(kind => canAllowAlways(kind))).toBe(false);
  });

  it('remembers only the two kinds of growth work that run inside a hard limit', () => {
    const scope = (action: string) => `team:ws/agent/${action}`;
    expect(canAllowAlways('team', scope('customer_issue'))).toBe(true);
    expect(canAllowAlways('team', scope('beta_grant'))).toBe(true);
    // Spending, a new channel, a new account and a plan change are always the user's own decision
    for (const action of ['spend', 'new_channel', 'new_account', 'plan_change', 'tool', 'post', 'outreach_email']) {
      expect(canAllowAlways('team', scope(action))).toBe(false);
    }
    // A team rule with no place, or a place that is not a team's, covers nothing
    expect(canAllowAlways('team')).toBe(false);
    expect(canAllowAlways('team', 'example.com/app')).toBe(false);
    expect(canAllowAlways('team', 'team:ws/agent/customer_issue/extra')).toBe(false);
  });
});

describe('permissionRulesStore', () => {
  beforeEach(async () => {
    for (const rule of await permissionRulesStore.list()) await permissionRulesStore.remove(rule.id);
  });

  it('saves, finds, counts and removes a rule', async () => {
    const rule = await permissionRulesStore.allow({
      kind: 'send',
      scope: toBob,
      label: 'Send to bob on Gmail',
    });
    expect(rule).not.toBeNull();
    expect(await permissionRulesStore.find('send', toBob)).toMatchObject({ id: rule!.id });
    expect(await permissionRulesStore.find('submit', toBob)).toBeNull();
    await permissionRulesStore.used(rule!.id, 42);
    expect((await permissionRulesStore.list())[0]).toMatchObject({ uses: 1, lastUsedAt: 42 });
    await permissionRulesStore.remove(rule!.id);
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });

  it('does not bring a removed rule back when a use is counted after it', async () => {
    const rule = await permissionRulesStore.allow({ kind: 'submit', scope: 'b.example', label: 'b' });
    await permissionRulesStore.remove(rule!.id);
    await permissionRulesStore.used(rule!.id);
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });

  it('keeps one rule per kind and place', async () => {
    await permissionRulesStore.allow({ kind: 'submit', scope: 'a.example', label: 'a' });
    await permissionRulesStore.allow({ kind: 'submit', scope: 'a.example', label: 'a again' });
    expect(await permissionRulesStore.list()).toHaveLength(1);
  });

  it('refuses a rule for a kind that always asks, whatever the caller sends', async () => {
    expect(await permissionRulesStore.allow({ kind: 'delete', scope: 'a.example', label: 'x' })).toBeNull();
    expect(await permissionRulesStore.allow({ kind: 'send', scope: '', label: 'x' })).toBeNull();
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });

  it('never keeps a team rule for spending, a new channel, a new account or a plan change', async () => {
    for (const action of ['spend', 'new_channel', 'new_account', 'plan_change'] as const) {
      const scope = teamScope('ws', 'agent', action);
      expect(await permissionRulesStore.allow({ kind: 'team', scope, label: action })).toBeNull();
      expect(await permissionRulesStore.find('team', scope)).toBeNull();
    }
    expect(await permissionRulesStore.list()).toHaveLength(0);
    const kept = await permissionRulesStore.allow({
      kind: 'team',
      scope: teamScope('ws', 'agent', 'customer_issue'),
      label: 'Issues from customers',
    });
    expect(kept).not.toBeNull();
    // One agent's rule is not another agent's, nor another product's
    expect(await permissionRulesStore.find('team', teamScope('ws', 'other', 'customer_issue'))).toBeNull();
    expect(await permissionRulesStore.find('team', teamScope('ws2', 'agent', 'customer_issue'))).toBeNull();
  });

  it('names a tool by its hash, so a changed tool is asked about again', () => {
    expect(toolScope('c1', 'send_message', 'abcdef0123456789zz')).toBe('tool:c1/send_message@abcdef0123456789');
    expect(toolScope('c1', 'send_message', 'ffff')).not.toBe(toolScope('c1', 'send_message', 'abcd'));
  });
});

describe('send rules by recipient (#462)', () => {
  beforeEach(async () => {
    await permissionRulesStore.clear();
  });

  it('names the recipients, the place and the workspace, in any order and case', () => {
    expect(toBob).toBe('mail.google.com/mail/u/0|to:bob@example.com|ws:ws1');
    expect(sendScope(GMAIL, ['Carol@Example.com ', 'bob@example.com'], 'ws1')).toBe(
      sendScope(GMAIL, ['bob@example.com', 'carol@example.com'], 'ws1'),
    );
    expect(sendScope(GMAIL, ['bob@example.com'], null)).toBe('mail.google.com/mail/u/0|to:bob@example.com|ws:-');
  });

  it('is no scope at all when the recipients or the place cannot be named', () => {
    expect(sendScope(GMAIL, [], 'ws1')).toBe('');
    expect(sendScope('', ['bob@example.com'], 'ws1')).toBe('');
    expect(sendScope(GMAIL, ['bob@example.com', ''], 'ws1')).toBe('');
    expect(sendScope(GMAIL, ['bob@example.com|to:x'], 'ws1')).toBe('');
    expect(sendScope(GMAIL, ['bob smith'], 'ws1')).toBe('');
  });

  it('never keeps or answers a send rule for a whole site or every call', async () => {
    for (const scope of [GMAIL, 'mail.google.com/mail', 'web.whatsapp.com', 'meet:speak', `${GMAIL}|to:|ws:x`]) {
      expect(canAllowAlways('send', scope)).toBe(false);
      expect(await permissionRulesStore.allow({ kind: 'send', scope, label: 'broad' })).toBeNull();
    }
    expect(canAllowAlways('send', meetSpeakScope('abc-defg-hij'))).toBe(true);
    expect(canAllowAlways('send', 'whatsapp:+15550100')).toBe(true);
    expect(meetSpeakScope(null)).toBe('');
  });

  it('a saved "send mail" rule does not answer for a new recipient, another account or another workspace', async () => {
    await permissionRulesStore.allow({ kind: 'send', scope: toBob, label: 'bob' });
    expect(await permissionRulesStore.find('send', toBob)).not.toBeNull();
    expect(await permissionRulesStore.find('send', sendScope(GMAIL, ['carol@example.com'], 'ws1'))).toBeNull();
    expect(
      await permissionRulesStore.find('send', sendScope(GMAIL, ['bob@example.com', 'carol@example.com'], 'ws1')),
    ).toBeNull();
    expect(
      await permissionRulesStore.find('send', sendScope('mail.google.com/mail/u/1', ['bob@example.com'], 'ws1')),
    ).toBeNull();
    expect(await permissionRulesStore.find('send', sendScope(GMAIL, ['bob@example.com'], 'ws2'))).toBeNull();
  });

  it('a meeting rule speaks in that one call only', async () => {
    await permissionRulesStore.allow({ kind: 'send', scope: meetSpeakScope('abc-defg-hij'), label: 'm' });
    expect(await permissionRulesStore.find('send', meetSpeakScope('abc-defg-hij'))).not.toBeNull();
    expect(await permissionRulesStore.find('send', meetSpeakScope('xyz-abcd-efg'))).toBeNull();
  });

  it('retires a broad send rule saved before #462: it shows, and answers nothing', async () => {
    await permissionRulesStore.set({
      rules: [
        { id: 'old', kind: 'send', scope: GMAIL, label: 'Send on Gmail', createdAt: 1, lastUsedAt: null, uses: 0 },
      ],
    });
    const [old] = await permissionRulesStore.list();
    expect(ruleState(old!)).toBe('retired');
    expect(await permissionRulesStore.find('send', GMAIL)).toBeNull();
  });
});

describe('how long a rule lasts (#462)', () => {
  const place = 'app.example.com/crm';
  beforeEach(async () => {
    await permissionRulesStore.clear();
  });

  it('reads a duration from a message, and nothing unknown becomes "always"', () => {
    expect(ruleDurationOf('task')).toBe('task');
    expect(ruleDurationOf('week')).toBe('week');
    expect(ruleDurationOf('always')).toBe('always');
    expect(ruleDurationOf(true)).toBe('always');
    for (const value of [false, 'forever', 1, null, undefined, {}]) expect(ruleDurationOf(value)).toBeNull();
  });

  it('a 7-day rule ends after 7 days', async () => {
    const rule = await permissionRulesStore.allow(
      { kind: 'submit', scope: place, label: 'x' },
      { duration: 'week', now: 0 },
    );
    expect(rule!.expiresAt).toBe(7 * 24 * 3600 * 1000);
    expect(await permissionRulesStore.find('submit', place, { now: 6 * 24 * 3600 * 1000 })).not.toBeNull();
    expect(await permissionRulesStore.find('submit', place, { now: 7 * 24 * 3600 * 1000 })).toBeNull();
    expect(ruleState(rule!, 8 * 24 * 3600 * 1000)).toBe('expired');
  });

  it('a task rule answers only its own task, and ends within a day', async () => {
    expect(
      await permissionRulesStore.allow({ kind: 'submit', scope: place, label: 'x' }, { duration: 'task' }),
    ).toBeNull();
    await permissionRulesStore.allow(
      { kind: 'submit', scope: place, label: 'x' },
      { duration: 'task', taskId: 't1', now: 0 },
    );
    expect(await permissionRulesStore.find('submit', place, { taskId: 't1', now: 1 })).not.toBeNull();
    expect(await permissionRulesStore.find('submit', place, { taskId: 't2', now: 1 })).toBeNull();
    expect(await permissionRulesStore.find('submit', place, { now: 1 })).toBeNull();
    expect(await permissionRulesStore.find('submit', place, { taskId: 't1', now: 24 * 3600 * 1000 })).toBeNull();
  });

  it('an always rule has no end, and a newer answer for the same place replaces the older', async () => {
    await permissionRulesStore.allow({ kind: 'submit', scope: place, label: 'x' }, { duration: 'task', taskId: 't1' });
    const always = await permissionRulesStore.allow(
      { kind: 'submit', scope: place, label: 'x' },
      { duration: 'always' },
    );
    expect(always!.expiresAt).toBeNull();
    expect(await permissionRulesStore.list()).toHaveLength(1);
    expect(
      await permissionRulesStore.find('submit', place, { taskId: 't2', now: Date.now() + 365 * 24 * 3600 * 1000 }),
    ).not.toBeNull();
  });

  it('Reset all removes every rule and its counts', async () => {
    const rule = await permissionRulesStore.allow({ kind: 'submit', scope: place, label: 'x' });
    await permissionRulesStore.used(rule!.id);
    await permissionRulesStore.clear();
    expect(await permissionRulesStore.list()).toHaveLength(0);
  });
});
