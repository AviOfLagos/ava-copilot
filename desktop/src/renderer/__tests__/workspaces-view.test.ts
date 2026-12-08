import { describe, expect, it } from 'vitest';
import { DESKTOP_WORKSPACES_ROUTES, productFieldsSchema, productWidens, WORKSPACES_ROUTES } from '@protocol';
import type { MirrorGrowth, MirrorOffer, MirrorProduct, MirrorWorkspace } from '@protocol';
import { isViewPath } from '../../main/brain';
import { listViews } from '../views/registry';
import '../views/register';
import {
  badNumbers,
  countsLine,
  dayValue,
  freshness,
  growthStatus,
  neverRead,
  keywordsFromText,
  moveLine,
  nameTaken,
  NOT_SET,
  offerTitle,
  PRODUCT_GROUPS,
  productFromForm,
  productToForm,
  setByWords,
  shownField,
  STALE_MS,
  tokenHint,
  tokenLine,
  undoLeft,
} from '../views/workspaces/workspaces-text';

// The product's fields, without the workspace it is of and when it was saved
const withoutIds = <T extends { workspaceId: string; updatedAt: number }>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'workspaceId' && key !== 'updatedAt')) as Omit<
    T,
    'workspaceId' | 'updatedAt'
  >;

// Made-up workspaces and products only: the repo is public
const workspace = (id: string, name: string): MirrorWorkspace => ({
  id,
  name,
  about: '',
  keywords: [],
  accounts: {},
  isDefault: false,
  counts: { task: 0, thread: 0, meeting: 0, kb: 0 },
  items: [],
});
const product: MirrorProduct = {
  workspaceId: 'w1',
  name: 'Example app',
  url: 'https://example.com',
  oneLiner: '',
  audience: ['Small teams', 'Freelancers'],
  problem: '',
  alternatives: [],
  differentiators: [],
  pricing: '',
  stage: 'beta',
  repo: '',
  superAdmin: null,
  slackChannels: [{ name: '#example-alerts', id: 'C0EXAMPLE1' }],
  agentApi: { kind: 'suture-agent-v1', baseUrl: 'https://admin.example.com' },
  social: { x: { handle: '@example', account: 'login@example.com' } },
  email: null,
  postalAddress: '',
  notify: null,
  northStar: { metric: 'signups', weeklyTarget: 20 },
  budget: { totalUsd: 100, spentUsd: 40 },
  betaRule: null,
  never: [],
  updatedAt: 9,
};

describe('the Workspaces, Product and Numbers views', () => {
  it('register through the registry, and read only their own Ava Brain routes', () => {
    const ids = listViews().map(view => view.id);
    expect(ids).toEqual(expect.arrayContaining(['workspaces', 'products', 'growth']));
    expect(isViewPath(DESKTOP_WORKSPACES_ROUTES.read)).toBe(true);
    expect(isViewPath(DESKTOP_WORKSPACES_ROUTES.change)).toBe(true);
    // The extension's own route is never the window's
    expect(isViewPath(WORKSPACES_ROUTES.push)).toBe(false);
  });

  it('say what is in a workspace and who placed it', () => {
    expect(countsLine({ task: 2, thread: 1, meeting: 0, kb: 0 })).toBe('2 tasks · 1 chat');
    expect(countsLine({ task: 0, thread: 0, meeting: 0, kb: 0 })).toBe('Nothing in it yet');
    expect(setByWords('avi')).toBe('placed by you');
    expect(setByWords(null)).toBe('');
    expect(nameTaken([workspace('w1', 'Example'), workspace('w2', 'Other')], 'w1', ' other ')).toMatch(
      /already a workspace called Other/,
    );
    expect(nameTaken([workspace('w1', 'Example')], 'w1', 'Example')).toBeNull();
    expect(keywordsFromText('a, b,, c ')).toEqual(['a', 'b', 'c']);
    const offer: MirrorOffer = {
      id: 'wso_aaaaaaaaaa',
      kind: 'wrong',
      workspaceId: 'w2',
      workspaceName: 'Other',
      items: [],
      createdAt: 0,
    };
    expect(offerTitle(offer, 2)).toBe('2 may belong in Other instead');
    expect(offerTitle({ ...offer, kind: 'guess' }, 2)).toBe('2 things with no workspace look like Other');
    expect(offerTitle({ ...offer, kind: 'guess' }, 1)).toBe('1 thing with no workspace looks like Other');
    const move = { id: 'm', by: 'rule' as const, workspaceName: 'Other', count: 2, at: 0, undoUntil: 7 * 86_400_000 };
    expect(moveLine(move)).toBe('Moved 2 things to Other by a rule');
    expect(undoLeft(move, 0)).toBe('undo for 7 more days');
    expect(undoLeft(move, move.undoUntil)).toBe('too long ago to undo');
  });

  it('says when the browser has not sent its picture, or not lately', () => {
    expect(freshness({ receivedAt: null }, 0)).toMatch(/kept by Ava in your browser/);
    expect(freshness({ receivedAt: 0 }, STALE_MS - 1)).toBeNull();
    expect(freshness({ receivedAt: 0 }, STALE_MS + 60_000)).toMatch(/looked 6 minutes ago/);
  });

  it('shows an empty product field as Not set, and saves the form back as the same fields', () => {
    const form = productToForm(product);
    const fields = PRODUCT_GROUPS.flatMap(group => group.fields);
    const field = (key: string) => fields.find(item => item.key === key)!;
    expect(shownField(field('pricing'), form)).toBe(NOT_SET);
    expect(shownField(field('notify'), form)).toBe(NOT_SET);
    expect(shownField(field('stage'), form)).toBe('Beta');
    expect(shownField(field('audience'), form)).toBe('Small teams; Freelancers');
    const back = productFieldsSchema.parse(productFromForm(form, product));
    const same = withoutIds(product);
    expect(back).toEqual(same);
    // No product yet: every field empty, nothing guessed
    const blank = productFromForm(productToForm(null), null);
    expect(blank).toMatchObject({
      stage: null,
      budget: null,
      betaRule: null,
      northStar: null,
      email: null,
      social: {},
    });
  });

  it('keeps what was spent, and asks twice only for more to spend', () => {
    const raised = productFromForm({ ...productToForm(product), budget: '250' }, product);
    expect(raised.budget).toEqual({ totalUsd: 250, spentUsd: 40 });
    expect(productWidens(product, raised)).toBe(true);
    expect(productWidens(product, productFromForm({ ...productToForm(product), pricing: 'Free' }, product))).toBe(
      false,
    );
    expect(badNumbers({ ...productToForm(product), budget: 'lots' })).toEqual(['Marketing budget (USD)']);
  });

  it('shows a number not read as no reading with why, never as 0', () => {
    expect(dayValue({ date: '2026-11-29', value: 0, reason: null, reasonText: '', detail: null }).text).toBe('0');
    expect(
      dayValue({
        date: '2026-11-29',
        value: null,
        reason: 'unauthorized',
        reasonText: 'The token was refused.',
        detail: null,
      }),
    ).toEqual({
      text: 'no reading',
      why: 'The token was refused.',
    });
    const growth = { workspaceId: 'w1', hasApi: true, hasToken: false, sources: [], metrics: [] };
    expect(growthStatus(growth)).toBe('Not read yet.');
    expect(growthStatus({ ...growth, hasApi: false })).toMatch(/No numbers API address/);
    expect(tokenLine(growth)).toMatch(/paste it in the browser/);
    // Hand QA 2026-12-08: a product never read shows its reason once, not a grid of "no reading" and three repeats
    const noToken = {
      ...growth,
      sources: [
        {
          source: 'product',
          status: 'not_connected',
          reason: 'no_token',
          reasonText: 'No token for the product API is saved in Ava yet. Paste it under Numbers.',
          lastOkAt: null,
        },
      ],
      metrics: [
        {
          source: 'product',
          metric: 'signups',
          total: null,
          days: [{ date: '2026-12-07', value: null, reason: 'no_token', reasonText: 'No token.', detail: null }],
        },
      ],
    } as unknown as MirrorGrowth;
    expect(neverRead(noToken)).toBe(true);
    expect(tokenHint(noToken)).toBeNull();
    const vague = { ...noToken, sources: [{ ...noToken.sources[0], reasonText: 'No token.' }] };
    expect(tokenHint(vague)).toMatch(/paste it in the browser/);
    expect(tokenHint(growth)).toMatch(/paste it in the browser/);
    const oneDay = noToken.metrics[0].days[0];
    expect(neverRead({ ...noToken, metrics: [{ ...noToken.metrics[0], days: [{ ...oneDay, value: 3 }] }] })).toBe(
      false,
    );
    expect(
      growthStatus({
        ...growth,
        sources: [
          {
            source: 'product',
            status: 'not_connected',
            reason: 'no_token',
            reasonText: 'No token is saved.',
            detail: null,
            checkedAt: 1,
            lastOkAt: null,
          },
        ],
      }),
    ).toBe('Not connected: No token is saved.');
  });
});
