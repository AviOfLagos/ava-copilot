import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const data: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in data).map(k => [k, data[k]])),
        set: async (items: Record<string, unknown>) => Object.assign(data, items),
        onChanged: { addListener: () => undefined },
      },
      session: {
        get: async (key: string) => (key in data ? { [key]: data[key] } : {}),
        set: async (items: Record<string, unknown>) => Object.assign(data, items),
      },
    },
    i18n: { getMessage: (key: string) => key },
  });
});

const { db, gateSettingsStore, threadStore, workspaceStore } = await import('@extension/storage');
const { reviewAction } = await import('../review');
const { readAccountRaw } = await import('../account');
const { readCommitContent, readCommitEffect, readFocus } = await import('../probes');
const { ConfirmGate } = await import('../confirmGate');
const { ExecutionState } = await import('../../agent/event/types');
import type { ConfirmRequest } from '@extension/storage';
import type { AgentContext } from '../../agent/types';
import type Page from '../../browser/page';
import type { AccountRaw } from '../account';

/**
 * The account check before acting (#43), through the real gate: a post on X under another account, or with no one
 * signed in, never runs; under the workspace's account it does; posting to a second account asks first.
 */

function fakePage(url: string, account: () => AccountRaw) {
  return {
    url: () => url,
    title: async () => 'Post',
    evaluateInPage: async (fn: unknown) => {
      if (fn === readAccountRaw) return account();
      if (fn === readFocus) return { where: 'element', element: { tagName: 'div', attributes: {}, text: '' } };
      if (fn === readCommitContent) return { fields: [{ label: 'Post', value: 'Hello' }], context: '' };
      if (fn === readCommitEffect) return { url, visible: [0], pending: [false] };
      throw new Error('unexpected probe');
    },
  } as unknown as Page;
}

function fakeContext(taskId: string, answer = true) {
  const confirmGate = new ConfirmGate();
  const requests: ConfirmRequest[] = [];
  const context = {
    taskId,
    confirmGate,
    controller: new AbortController(),
    stop: vi.fn(async () => confirmGate.cancelAll()),
    markForm: vi.fn(),
    emitEvent: vi.fn(async (_actor: unknown, state: string, details: string) => {
      if (state === ExecutionState.ACT_CONFIRM) {
        const request = JSON.parse(details) as ConfirmRequest;
        requests.push(request);
        setTimeout(() => confirmGate.answer(request.id, answer));
      }
    }),
  };
  return { context: context as unknown as AgentContext, requests };
}

// Ctrl+Enter in X's composer: a post
const post = { action: 'send_keys' as const, args: { keys: 'Control+Enter', intent: 'Post it', commits: true } };

async function taskIn(workspaceId: string) {
  const thread = await threadStore.create({ origin: 'user', workspaceId });
  return thread.id;
}

async function seed(accounts: Record<string, string>) {
  await workspaceStore.set({
    items: [
      { id: 'brand', name: 'Brand', about: '', keywords: [], accounts, createdAt: 1 },
      { id: 'none', name: 'None', about: '', keywords: [], accounts: {}, createdAt: 1 },
    ],
    seeded: true,
    defaultWorkspaceId: 'brand',
    defaultWorkspaceMigrated: true,
  });
}

beforeEach(async () => {
  await db.doOnce.clear();
  await seed({ x: '@sampleco' });
  // Posts go through without a card unless something asks for one
  const settings = await gateSettingsStore.getSettings();
  await gateSettingsStore.set({ ...settings, confirm: { ...settings.confirm, publish: false, send: false } });
});

describe('account check before acting (#43)', () => {
  it('refuses a post on X under another account, and says whom to sign in as', async () => {
    const { context, requests } = fakeContext(await taskIn('brand'));
    const page = fakePage('https://x.com/compose/post', () => ({
      url: 'https://x.com/compose/post',
      labels: ['Someone @someone'],
      signedOut: false,
    }));
    const review = await reviewAction(context, page, post);
    expect(review.proceed).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0].mode).toBe('needs_user');
    expect(requests[0].context).toBe('gate_account_other');
  });

  it('refuses when no one is signed in', async () => {
    const { context, requests } = fakeContext(await taskIn('brand'));
    const page = fakePage('https://x.com/compose/post', () => ({ url: 'https://x.com/', labels: [], signedOut: true }));
    expect((await reviewAction(context, page, post)).proceed).toBe(false);
    expect(requests[0].context).toBe('gate_account_signIn');
  });

  it('stops the task when the user stops instead of signing in', async () => {
    const { context } = fakeContext(await taskIn('brand'), false);
    const page = fakePage('https://x.com/compose/post', () => ({ url: 'https://x.com/', labels: [], signedOut: true }));
    expect((await reviewAction(context, page, post)).proceed).toBe(false);
    expect(context.stop).toHaveBeenCalled();
  });

  it('lets the post through under the workspace account', async () => {
    const { context, requests } = fakeContext(await taskIn('brand'));
    const page = fakePage('https://x.com/compose/post', () => ({
      url: 'https://x.com/compose/post',
      labels: ['Sample Co @sampleco'],
      signedOut: false,
    }));
    expect((await reviewAction(context, page, post)).proceed).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it('asks once when the page does not show the account, then goes on', async () => {
    const { context, requests } = fakeContext(await taskIn('brand'));
    const page = fakePage('https://x.com/compose/post', () => ({
      url: 'https://x.com/',
      labels: [],
      signedOut: false,
    }));
    expect((await reviewAction(context, page, post)).proceed).toBe(false);
    expect(requests[0].context).toBe('gate_account_unknown');
    expect((await reviewAction(context, page, post)).proceed).toBe(true);
    expect(requests).toHaveLength(1);
  });

  it('a check given on a page with an unreadable label holds only while that label shows', async () => {
    const { context, requests } = fakeContext(await taskIn('brand'));
    let dropped = '400:aaaa';
    const page = fakePage('https://x.com/compose/post', () => ({
      url: 'https://x.com/',
      labels: ['Sample Co @sampleco'],
      signedOut: false,
      dropped,
    }));
    expect((await reviewAction(context, page, post)).proceed).toBe(false);
    expect(requests[0].context).toBe('gate_account_unknown');
    expect((await reviewAction(context, page, post)).proceed).toBe(true);
    dropped = '400:bbbb';
    expect((await reviewAction(context, page, post)).proceed).toBe(false);
    expect(requests).toHaveLength(2);
  });

  it('checks nothing in a workspace with no account for the site, or on another site', async () => {
    const { context, requests } = fakeContext(await taskIn('none'));
    const page = fakePage('https://x.com/compose/post', () => ({ url: 'https://x.com/', labels: [], signedOut: true }));
    expect((await reviewAction(context, page, post)).proceed).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it('after a post under one account, a post under another waits for the click', async () => {
    await seed({ x: '@sampleco', google: 'team@example.org' });
    const { context, requests } = fakeContext(await taskIn('brand'));
    const x = fakePage('https://x.com/compose/post', () => ({
      url: 'https://x.com/',
      labels: ['@sampleco'],
      signedOut: false,
    }));
    expect((await reviewAction(context, x, post)).proceed).toBe(true);
    expect(requests).toHaveLength(0);
    const mail = fakePage('https://mail.google.com/mail/u/0/', () => ({
      url: 'https://mail.google.com/',
      labels: ['Google Account: Team (team@example.org)'],
      signedOut: false,
    }));
    expect((await reviewAction(context, mail, post)).proceed).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0].mode).toBe('commit');
  });
});
