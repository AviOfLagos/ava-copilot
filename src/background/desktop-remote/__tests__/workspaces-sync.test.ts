import { describe, expect, it, vi } from 'vitest';
import { emptyProductProfile } from '@extension/storage';
import type { ProductProfile } from '@extension/storage';
import { workspacesMirrorSchema, workspaceStamp } from '@src/shared/lib/protocol/companion';
import type {
  ProductFields,
  WorkspacesChange,
  WorkspacesMirror,
  WorkspacesPushReply,
  WorkspacesPushRequest,
} from '@src/shared/lib/protocol/companion';
import { makeOffer } from '../../workspaces/place';
import { HARBOR, item, ORCHID, rig } from '../../workspaces/__tests__/fixtures';
import {
  applyWorkspacesChange,
  buildWorkspacesMirror,
  DEFAULT_WORKSPACES_SYNC_STATE,
  shownMetric,
  workspaceFields,
  WORKSPACES_RESEND_MS,
  WorkspacesSync,
} from '../workspaces-sync';
import type { WorkspacesApplyDeps, WorkspacesSyncState } from '../workspaces-sync';

// The product's fields, without the workspace it is of and when it was saved
const withoutIds = <T extends { workspaceId: string; updatedAt: number }>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'workspaceId' && key !== 'updatedAt')) as Omit<
    T,
    'workspaceId' | 'updatedAt'
  >;

// Made-up workspaces and products only: the repo is public

const profile = (changes: Partial<ProductProfile> = {}): ProductProfile => ({
  ...emptyProductProfile({ id: 'orchid', name: 'Orchid app' }),
  oneLiner: 'Plants, watered',
  budget: { totalUsd: 100, spentUsd: 30 },
  updatedAt: 7,
  ...changes,
});
const fields = (p: ProductProfile): ProductFields => {
  const rest = withoutIds(p);
  return rest;
};

function setup(
  items = [item('1', 'Write the brief', { workspaceId: 'harbor', setBy: 'avi' }), item('2', 'Loose note')],
) {
  const deps = rig(items);
  const products = new Map<string, ProductProfile>([['orchid', profile()]]);
  let defaultId: string | null = null;
  const apply: WorkspacesApplyDeps = {
    place: deps,
    setDefault: async id => {
      defaultId = id;
    },
    products: {
      get: async id => products.get(id),
      save: async next => {
        products.set(next.workspaceId, { ...next, updatedAt: next.updatedAt + 1 });
      },
      remove: async id => {
        products.delete(id);
      },
    },
    readNow: vi.fn(async () => undefined),
  };
  const mirror = async (): Promise<WorkspacesMirror> =>
    buildWorkspacesMirror({
      workspaces: deps.book,
      defaultId,
      items: await deps.items.list(),
      placement: await deps.state(),
      products: Object.fromEntries(products),
      growth: [],
      now: deps.clock.now,
    });
  return { deps, products, apply, mirror, defaultId: () => defaultId };
}

describe('buildWorkspacesMirror', () => {
  it('pictures each workspace with what is in it and who placed it, what is in none, and open offers', async () => {
    const { deps, mirror } = setup();
    await makeOffer(deps, { kind: 'guess', workspace: ORCHID, items: [item('2', 'Loose note')] });
    const picture = workspacesMirrorSchema.parse(await mirror());
    expect(picture.workspaces.map(item => item.name)).toEqual(['Orchid Labs', 'Harbor']);
    expect(picture.workspaces[1]).toMatchObject({
      counts: { task: 1, thread: 0, meeting: 0, kb: 0 },
      items: [{ kind: 'task', id: '1', title: 'Write the brief', setBy: 'avi' }],
    });
    expect(picture.unplaced.map(one => one.id)).toEqual(['2']);
    expect(picture.offers).toHaveLength(1);
    expect(picture.products[0]).toMatchObject({ workspaceId: 'orchid', budget: { totalUsd: 100, spentUsd: 30 } });
  });

  it('shows a day not read as no reading with why, never as 0', () => {
    const metric = shownMetric(
      {
        metric: 'signups',
        total: 3,
        byDay: [
          { date: '2026-11-28', value: 3, readAt: 1, reason: null, detail: null },
          { date: '2026-11-29', value: null, readAt: null, reason: 'unauthorized', detail: '401' },
          { date: '2026-11-30', value: null, readAt: null, reason: null, detail: null },
        ],
      },
      'product',
      reason => `why: ${reason}`,
    );
    expect(metric.days).toEqual([
      { date: '2026-11-28', value: 3, reason: null, reasonText: '', detail: null },
      { date: '2026-11-29', value: null, reason: 'unauthorized', reasonText: 'why: unauthorized', detail: '401' },
      { date: '2026-11-30', value: null, reason: null, reasonText: '', detail: null },
    ]);
  });
});

describe('applyWorkspacesChange', () => {
  it('moves a thing on his click as his own placing, only from where he saw it', async () => {
    const { deps, apply } = setup([item('1', 'Rule placed', { workspaceId: 'harbor', setBy: 'rule' }), item('2', 'x')]);
    await applyWorkspacesChange(apply, {
      kind: 'item-move',
      ref: { kind: 'task', id: '1' },
      from: 'harbor',
      to: 'orchid',
    });
    // Every writer of workspaceId also writes workspaceSetBy: his click in the app is 'avi'
    expect(deps.source.at('1')).toMatchObject({ workspaceId: 'orchid', setBy: 'avi' });
    // Seen in no workspace, but it is in Orchid now: not moved
    await expect(
      applyWorkspacesChange(apply, { kind: 'item-move', ref: { kind: 'task', id: '1' }, from: null, to: 'harbor' }),
    ).rejects.toThrow(/moved in the browser/);
    expect(deps.source.at('1').workspaceId).toBe('orchid');
  });

  it('accepting an offer from the app never moves what he placed himself', async () => {
    const { deps, apply } = setup([item('1', 'a'), item('2', 'b')]);
    const offer = await makeOffer(deps, { kind: 'guess', workspace: ORCHID, items: [item('1', 'a'), item('2', 'b')] });
    // He placed the first one in the browser after the offer was made
    deps.source.at('1').workspaceId = 'harbor';
    deps.source.at('1').setBy = 'avi';
    await applyWorkspacesChange(apply, {
      kind: 'offer-accept',
      offerId: offer!.id,
      refs: [
        { kind: 'task', id: '1' },
        { kind: 'task', id: '2' },
      ],
    });
    expect(deps.source.at('1')).toMatchObject({ workspaceId: 'harbor', setBy: 'avi' });
    expect(deps.source.at('2')).toMatchObject({ workspaceId: 'orchid', setBy: 'avi' });
    expect((await deps.state()).offers[0].status).toBe('moved');
  });

  it('shows and answers only an offer it can show whole: what is not ticked is declined for good', async () => {
    const many = Array.from({ length: 45 }, (_, i) => item(`n${i}`, `Thing ${i}`));
    const { deps, apply, mirror } = setup(many);
    const offer = await makeOffer(deps, { kind: 'sheet', workspace: ORCHID, items: many });
    expect((await mirror()).offers).toEqual([]);
    await expect(
      applyWorkspacesChange(apply, { kind: 'offer-accept', offerId: offer!.id, refs: [{ kind: 'task', id: 'n0' }] }),
    ).rejects.toThrow(/answer it in the browser/);
    expect((await deps.state()).declined).toEqual([]);
  });

  it('refuses an edit that would write back words the app shortened', async () => {
    const { deps, apply } = setup();
    deps.book[0] = { ...ORCHID, keywords: ['x'.repeat(70)] };
    const change: WorkspacesChange = {
      kind: 'workspace-edit',
      id: 'orchid',
      base: workspaceStamp(workspaceFields(deps.book[0])),
      name: 'Orchid',
      about: '',
      keywords: ['x'.repeat(60)],
      accounts: {},
    };
    await expect(applyWorkspacesChange(apply, change)).rejects.toThrow(/too long for the app/);
    expect(deps.book[0].keywords[0]).toHaveLength(70);
  });

  it('undoes a move, and dismisses an offer once', async () => {
    const { deps, apply, mirror } = setup([item('2', 'b')]);
    await applyWorkspacesChange(apply, { kind: 'item-move', ref: { kind: 'task', id: '2' }, from: null, to: 'harbor' });
    const [move] = (await mirror()).moves;
    expect(move).toMatchObject({ by: 'sheet', workspaceName: 'Harbor', count: 1 });
    await applyWorkspacesChange(apply, { kind: 'move-undo', moveId: move.id });
    expect(deps.source.at('2').workspaceId).toBeNull();
    expect((await mirror()).moves).toEqual([]);
    const offer = await makeOffer(deps, { kind: 'guess', workspace: HARBOR, items: [item('2', 'b')] });
    await applyWorkspacesChange(apply, { kind: 'offer-dismiss', offerId: offer!.id });
    await applyWorkspacesChange(apply, { kind: 'offer-dismiss', offerId: offer!.id });
    expect((await deps.state()).offers[0].status).toBe('dismissed');
  });

  it('renames only on the reading he saw, and never to a name taken', async () => {
    const { deps, apply } = setup();
    const base = workspaceStamp(workspaceFields(ORCHID));
    const edit: WorkspacesChange = {
      kind: 'workspace-edit',
      id: 'orchid',
      base,
      name: 'Orchid',
      about: 'Plants',
      keywords: ['orchid'],
      accounts: {},
    };
    await expect(applyWorkspacesChange(apply, { ...edit, name: 'harbor' })).rejects.toThrow(/already a workspace/);
    await applyWorkspacesChange(apply, edit);
    expect(deps.book[0]).toMatchObject({ name: 'Orchid', about: 'Plants' });
    // The same change again was made on a reading that is no longer so
    await expect(applyWorkspacesChange(apply, { ...edit, name: 'Orchid 2' })).rejects.toThrow(/changed in the browser/);
  });

  it('saves a product on the version he saw and keeps what was spent', async () => {
    const { products, apply } = setup();
    const next = { ...fields(profile()), pricing: 'Free in beta', budget: { totalUsd: 200, spentUsd: 0 } };
    await expect(
      applyWorkspacesChange(apply, { kind: 'product-save', workspaceId: 'orchid', base: 6, profile: next }),
    ).rejects.toThrow(/changed in the browser/);
    await applyWorkspacesChange(apply, { kind: 'product-save', workspaceId: 'orchid', base: 7, profile: next });
    expect(products.get('orchid')).toMatchObject({ pricing: 'Free in beta', budget: { totalUsd: 200, spentUsd: 30 } });
    // Emptied, it is no product
    const blank = fields(emptyProductProfile({ id: 'orchid', name: '' }));
    await applyWorkspacesChange(apply, { kind: 'product-save', workspaceId: 'orchid', base: 8, profile: blank });
    expect(products.has('orchid')).toBe(false);
  });

  it('reads numbers again only for a product with an API address', async () => {
    const { products, apply } = setup();
    await expect(applyWorkspacesChange(apply, { kind: 'growth-read', workspaceId: 'orchid' })).rejects.toThrow(
      /No numbers API/,
    );
    products.set('orchid', profile({ agentApi: { kind: 'suture-agent-v1', baseUrl: 'https://admin.example.com' } }));
    await applyWorkspacesChange(apply, { kind: 'growth-read', workspaceId: 'orchid' });
    expect(apply.readNow).toHaveBeenCalledWith('orchid');
  });
});

describe('WorkspacesSync', () => {
  it('sends the picture when it changed or two minutes passed, and reports what it made and could not', async () => {
    let now = 1000;
    let state: WorkspacesSyncState = DEFAULT_WORKSPACES_SYNC_STATE;
    const picture = workspacesMirrorSchema.parse({
      workspaces: [],
      unplaced: [],
      unplacedCount: 0,
      offers: [],
      moves: [],
      products: [],
      growth: [],
      updatedAt: 0,
    });
    const pushes: WorkspacesPushRequest[] = [];
    let changes: WorkspacesPushReply['changes'] = [
      { id: 'a', at: 1, change: { kind: 'workspace-default', id: 'orchid' } },
      { id: 'b', at: 2, change: { kind: 'move-undo', moveId: 'wsm_aaaaaaaaaa' } },
    ];
    const sync = new WorkspacesSync({
      read: async () => ({ ...picture, updatedAt: now }),
      push: async request => {
        pushes.push(request);
        const reply = { ok: true as const, changes };
        changes = [];
        return reply;
      },
      apply: async change => {
        if (change.kind === 'move-undo') throw new Error('That move is no longer on record.');
      },
      getState: async () => state,
      setState: async next => {
        state = next;
      },
      now: () => now,
    });
    await sync.tick();
    expect(pushes[0].mirror).not.toBeNull();
    await sync.tick();
    expect(pushes[1]).toMatchObject({
      mirror: null,
      ack: ['a'],
      failed: [{ id: 'b', message: 'That move is no longer on record.' }],
    });
    now += WORKSPACES_RESEND_MS;
    await sync.tick();
    expect(pushes[2].mirror).not.toBeNull();
  });
});
