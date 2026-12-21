import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DESKTOP_WORKSPACES_ROUTES,
  desktopWorkspacesReplySchema,
  productWidens,
  WORKSPACES_ROUTES,
  workspacesPushReplySchema,
  workspaceStamp,
} from '@protocol';
import type { MirrorProduct, WorkspacesMirror } from '@protocol';
import { checkWorkspacesChange } from '../workspaces/routes';
import { WorkspacesStore } from '../workspaces/store';
import { startTestBrain } from './helpers';

// The product's fields, without the workspace it is of and when it was saved
const withoutIds = <T extends { workspaceId: string; updatedAt: number }>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'workspaceId' && key !== 'updatedAt')) as Omit<
    T,
    'workspaceId' | 'updatedAt'
  >;

// Made-up workspaces and products only: the repo is public
const product = (changes: Partial<MirrorProduct> = {}): MirrorProduct => ({
  workspaceId: 'w1',
  name: 'Example app',
  url: '',
  oneLiner: '',
  audience: [],
  problem: '',
  alternatives: [],
  differentiators: [],
  pricing: '',
  stage: null,
  repo: '',
  superAdmin: null,
  slackChannels: [],
  agentApi: null,
  social: {},
  email: null,
  postalAddress: '',
  notify: null,
  northStar: null,
  budget: { totalUsd: 100, spentUsd: 20 },
  betaRule: null,
  never: [],
  updatedAt: 5,
  ...changes,
});
const mirror = (): WorkspacesMirror => ({
  workspaces: [
    {
      id: 'w1',
      name: 'Example',
      about: 'A test workspace',
      keywords: ['example'],
      accounts: { github: 'example-org' },
      isDefault: true,
      counts: { task: 1, thread: 0, meeting: 0, kb: 0 },
      items: [{ kind: 'task', id: 't1', title: 'Write the page', setBy: 'avi' }],
    },
    {
      id: 'w2',
      name: 'Other',
      about: '',
      keywords: [],
      accounts: {},
      isDefault: false,
      counts: { task: 0, thread: 0, meeting: 0, kb: 0 },
      items: [],
    },
  ],
  unplaced: [{ kind: 'thread', id: 'c1', title: 'A chat', setBy: null }],
  unplacedCount: 1,
  offers: [
    {
      id: 'wso_aaaaaaaaaa',
      kind: 'guess',
      workspaceId: 'w2',
      workspaceName: 'Other',
      items: [{ kind: 'thread', id: 'c1', title: 'A chat', fromWorkspaceId: null }],
      createdAt: 1,
    },
  ],
  moves: [{ id: 'wsm_aaaaaaaaaa', by: 'rule', workspaceName: 'Example', count: 1, at: 1, undoUntil: 10 }],
  products: [product()],
  audience: [],
  growth: [
    {
      workspaceId: 'w1',
      hasApi: true,
      hasToken: false,
      sources: [],
      metrics: [
        {
          metric: 'signups',
          source: 'product',
          total: null,
          days: [{ date: '2026-11-29', value: null, reason: 'no_token', reasonText: 'No token.', detail: null }],
        },
      ],
    },
  ],
  updatedAt: 1,
});

describe('workspaces changes', () => {
  it('keeps the newest change per thing', () => {
    let n = 0;
    const store = new WorkspacesStore(new DatabaseSync(':memory:'), () => `id${++n}`);
    store.queue({ kind: 'workspace-default', id: 'w1' }, 1);
    store.queue({ kind: 'workspace-default', id: 'w2' }, 2);
    store.queue({ kind: 'offer-accept', offerId: 'wso_aaaaaaaaaa', refs: [] }, 3);
    store.queue({ kind: 'offer-dismiss', offerId: 'wso_aaaaaaaaaa' }, 4);
    expect(store.pending().map(item => item.change)).toEqual([
      { kind: 'workspace-default', id: 'w2' },
      { kind: 'offer-dismiss', offerId: 'wso_aaaaaaaaaa' },
    ]);
    store.fail([{ id: store.pending()[0].id, message: 'It did not work.' }], 5);
    expect(store.pending()).toHaveLength(1);
    expect(store.failed()).toEqual([{ at: 5, message: 'It did not work.' }]);
  });

  it('refuses a change made on an old picture, a taken name, or something gone', () => {
    const picture = mirror();
    const base = workspaceStamp(picture.workspaces[0]);
    const edit = {
      kind: 'workspace-edit' as const,
      id: 'w1',
      base,
      name: 'Renamed',
      about: '',
      keywords: [],
      accounts: {},
    };
    expect(checkWorkspacesChange(edit, picture)).toBe(false);
    expect(() => checkWorkspacesChange({ ...edit, base: 'old' }, picture)).toThrow(/changed in the browser/);
    expect(() => checkWorkspacesChange({ ...edit, name: 'other' }, picture)).toThrow(/already a workspace/);
    expect(() => checkWorkspacesChange(edit, null)).toThrow(/has not sent/);
    expect(() =>
      checkWorkspacesChange({ kind: 'item-move', ref: { kind: 'task', id: 't1' }, from: 'w1', to: 'gone' }, picture),
    ).toThrow(/no such workspace/);
    expect(() => checkWorkspacesChange({ kind: 'offer-dismiss', offerId: 'wso_bbbbbbbbbb' }, picture)).toThrow(
      /answered already/,
    );
    expect(() => checkWorkspacesChange({ kind: 'move-undo', moveId: 'wsm_bbbbbbbbbb' }, picture)).toThrow(
      /no longer on record/,
    );
    const fields = withoutIds(product());
    expect(() =>
      checkWorkspacesChange({ kind: 'product-save', workspaceId: 'w1', base: 4, profile: fields }, picture),
    ).toThrow(/changed in the browser/);
  });

  it('asks twice to switch the audience builder on or to turn free fire on, never to stop or answer it', () => {
    const picture = mirror();
    const settings = (changes: object) => ({ kind: 'audience-settings' as const, workspaceId: 'w1', ...changes });
    expect(checkWorkspacesChange(settings({ enabled: true }), picture)).toBe(true);
    expect(checkWorkspacesChange(settings({ freeFire: true }), picture)).toBe(true);
    expect(checkWorkspacesChange(settings({ freeFire: false, enabled: false }), picture)).toBe(false);
    expect(checkWorkspacesChange(settings({ description: 'founders' }), picture)).toBe(false);
    expect(checkWorkspacesChange({ kind: 'audience-stop', workspaceId: 'w1' }, picture)).toBe(false);
    expect(checkWorkspacesChange({ kind: 'audience-answer', workspaceId: 'w1', approve: [], skip: [] }, picture)).toBe(
      false,
    );
    expect(() => checkWorkspacesChange({ kind: 'audience-stop', workspaceId: 'gone' }, picture)).toThrow(
      /no such workspace/,
    );
  });

  it('asks twice for a budget or beta rule raised, not for one lowered or a fact changed', () => {
    const before = { budget: { totalUsd: 100, spentUsd: 20 }, betaRule: { testersPerWeek: 5, days: 14, plan: 'pro' } };
    expect(productWidens(before, { ...before, budget: { totalUsd: 150, spentUsd: 0 } })).toBe(true);
    expect(productWidens(before, { ...before, budget: { totalUsd: 50, spentUsd: 0 } })).toBe(false);
    expect(productWidens(before, { ...before, betaRule: { testersPerWeek: 6, days: 14, plan: 'pro' } })).toBe(true);
    expect(productWidens(before, { ...before, betaRule: { testersPerWeek: 5, days: 30, plan: 'pro' } })).toBe(true);
    expect(productWidens(before, { budget: null, betaRule: null })).toBe(false);
    expect(productWidens(null, { budget: { totalUsd: 10, spentUsd: 0 }, betaRule: null })).toBe(true);
    expect(productWidens(null, before)).toBe(true);
    expect(productWidens(before, before)).toBe(false);
  });
});

describe('Workspaces routes', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => {
    await test?.stop();
  });

  const desktop = async (path: string, body: unknown = {}) =>
    test.api(path, { method: 'POST', origin: null, token: test.brain.desktopToken, body: JSON.stringify(body) });
  const push = async (body: unknown) => {
    const response = await test.api(WORKSPACES_ROUTES.push, { method: 'POST', body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    return workspacesPushReplySchema.parse(await response.json());
  };
  const read = async () =>
    desktopWorkspacesReplySchema.parse(await (await desktop(DESKTOP_WORKSPACES_ROUTES.read)).json());
  const change = (body: unknown) => desktop(DESKTOP_WORKSPACES_ROUTES.change, body);

  it('shows the browser’s picture, queues his changes for it, and raises a budget only on his second click', async () => {
    test = await startTestBrain();
    await test.pair();

    expect(await read()).toMatchObject({ mirror: null, pending: [], failed: [] });
    // The extension's route is not the window's, and the other way round
    expect((await test.api(DESKTOP_WORKSPACES_ROUTES.read, { method: 'POST' })).status).toBe(403);
    expect((await desktop(WORKSPACES_ROUTES.push, { mirror: null })).status).toBe(403);
    // Nothing to change before the browser sent its picture
    expect((await change({ change: { kind: 'workspace-default', id: 'w1' } })).status).toBe(404);

    await push({ mirror: mirror() });
    const shown = await read();
    expect(shown.mirror?.workspaces.map(item => item.name)).toEqual(['Example', 'Other']);
    expect(shown.mirror?.growth[0].metrics[0].days[0]).toMatchObject({ value: null, reason: 'no_token' });

    const fields = withoutIds(product());
    const raise = {
      kind: 'product-save',
      workspaceId: 'w1',
      base: 5,
      profile: { ...fields, budget: { totalUsd: 500, spentUsd: 0 } },
    };
    expect((await change({ change: raise })).status).toBe(403);
    expect((await change({ change: raise, confirmed: true })).status).toBe(200);
    expect(
      (await change({ change: { kind: 'item-move', ref: { kind: 'thread', id: 'c1' }, from: null, to: 'w2' } })).status,
    ).toBe(200);

    const waiting = await push({ mirror: null });
    expect(waiting.changes.map(item => item.change.kind)).toEqual(['product-save', 'item-move']);
    await push({
      mirror: null,
      ack: [waiting.changes[0].id],
      failed: [{ id: waiting.changes[1].id, message: 'It moved since.' }],
    });
    const after = await read();
    expect(after.pending).toEqual([]);
    expect(after.failed[0].message).toBe('It moved since.');
  });
});
