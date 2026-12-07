import { describe, expect, it } from 'vitest';
import type { ProductProfile } from '@extension/storage';
import type { WhatsAppStatus } from '@src/shared/lib/protocol/companion';
import { briefMarkdown, healthLine, healthLines, record } from '../health';
import type { ConnectionHealth } from '../health';
import { checkDrive, checkProductApi, checkSlack, checkWhatsApp, runSelfTest } from '../run';
import type { SelfTestDeps } from '../run';

const NOW = 1_700_000_000_000;
const MIN = 60_000;

const whatsapp = (status: Partial<WhatsAppStatus>): WhatsAppStatus =>
  ({
    state: 'linked',
    qr: null,
    number: null,
    ownerNumber: null,
    message: null,
    queued: 0,
    sentLastHour: 0,
    sendLimitPerHour: 30,
    needsFirstMessage: false,
    connectCode: null,
    phoneConnected: true,
    reconnect: null,
    lastInAt: null,
    lastOutAt: null,
    ...status,
  }) as WhatsAppStatus;

const profile = (over: Partial<ProductProfile> = {}) =>
  ({ workspaceId: 'ws-1', slackChannels: [], agentApi: null, ...over }) as unknown as ProductProfile;

describe('the connection record', () => {
  it('keeps when each last worked, through failures, with the connection’s own later time when it has one', () => {
    let health: ConnectionHealth = {};
    health = record(health, 'drive', { kind: 'ok' }, NOW - 60 * MIN);
    health = record(health, 'drive', { kind: 'failed', reason: 'Drive answered 401' }, NOW);
    expect(health.drive).toEqual({
      lastOkAt: NOW - 60 * MIN,
      lastCheckAt: NOW,
      outcome: { kind: 'failed', reason: 'Drive answered 401' },
    });
    // WhatsApp's own last message is when it last worked
    health = record(health, 'whatsapp', { kind: 'ok' }, NOW, NOW - 2 * MIN);
    expect(health.whatsapp?.lastOkAt).toBe(NOW - 2 * MIN);
    expect(record({}, 'slack', { kind: 'failed', reason: 'x'.repeat(500) }, NOW).slack?.outcome).toEqual({
      kind: 'failed',
      reason: 'x'.repeat(200),
    });
  });

  it('says it in plain words, and leaves out what is not set up', () => {
    const health: ConnectionHealth = {
      whatsapp: { lastOkAt: NOW - 2 * MIN, lastCheckAt: NOW, outcome: { kind: 'ok' } },
      drive: {
        lastOkAt: NOW - 3 * 60 * MIN,
        lastCheckAt: NOW,
        outcome: { kind: 'failed', reason: 'Drive answered 401' },
      },
      slack: { lastOkAt: null, lastCheckAt: NOW, outcome: { kind: 'skipped', reason: 'no Slack channel set' } },
      product_api: { lastOkAt: null, lastCheckAt: NOW, outcome: { kind: 'failed', reason: 'no token saved' } },
    };
    expect(healthLines(health, NOW)).toEqual([
      'WhatsApp: working, last worked 2 min ago.',
      'Google Drive: not working (Drive answered 401), last worked 3 h ago.',
      'Product API: not working (no token saved), never worked yet.',
    ]);
    expect(healthLine('meet_self', undefined, NOW)).toBeNull();
  });

  it('puts only what is broken in the brief, and one line when all is well', () => {
    const ok = { lastOkAt: NOW, lastCheckAt: NOW, outcome: { kind: 'ok' } as const };
    expect(briefMarkdown({}, NOW)).toBeNull();
    expect(briefMarkdown({ whatsapp: ok, drive: ok }, NOW)).toBe('All 2 connections answered their last check.');
    expect(
      briefMarkdown(
        { whatsapp: ok, slack: { ...ok, outcome: { kind: 'failed', reason: 'Slack could not be read.' } } },
        NOW,
      ),
    ).toBe('- Slack: not working (Slack could not be read.), last worked just now.');
  });
});

describe('the checks', () => {
  it('reads WhatsApp’s state and its last message as when it last worked', async () => {
    expect(await checkWhatsApp({ whatsapp: async () => whatsapp({ lastInAt: 5, lastOutAt: 9 }) })).toEqual({
      id: 'whatsapp',
      outcome: { kind: 'ok' },
      workedAt: 9,
    });
    expect((await checkWhatsApp({ whatsapp: async () => whatsapp({ state: 'not_linked' }) })).outcome.kind).toBe(
      'skipped',
    );
    expect(
      (await checkWhatsApp({ whatsapp: async () => whatsapp({ reconnect: { since: 1, attempt: 3, nextAt: null } }) }))
        .outcome,
    ).toEqual({ kind: 'failed', reason: 'reconnecting, try 3' });
    expect(
      (
        await checkWhatsApp({
          whatsapp: async () => {
            throw new Error('down');
          },
        })
      ).outcome,
    ).toEqual({ kind: 'failed', reason: 'Ava Brain did not answer' });
  });

  it('counts a browser not paired with Ava Brain as nothing to test', async () => {
    expect((await checkWhatsApp({ whatsapp: async () => null })).outcome).toEqual({
      kind: 'skipped',
      reason: 'Ava Brain is not paired',
    });
  });

  it('says a lapsed Drive sign-in is broken, not missing', async () => {
    expect((await checkDrive({ drive: async () => 'signed_out' })).outcome).toEqual({
      kind: 'failed',
      reason: 'needs you to sign in again',
    });
  });

  it('pings Drive only when connected, and reports its refusal', async () => {
    expect((await checkDrive({ drive: async () => null })).outcome.kind).toBe('skipped');
    expect((await checkDrive({ drive: async () => ({ ping: async () => undefined }) })).outcome.kind).toBe('ok');
    const refused = await checkDrive({
      drive: async () => ({
        ping: async () => {
          throw new Error('Drive refused to list one file (401).');
        },
      }),
    });
    expect(refused.outcome).toEqual({ kind: 'failed', reason: 'Drive refused to list one file (401).' });
  });

  it('reads one hour of Slack, and calls a missing connector not set up rather than broken', async () => {
    const withChannel = profile({ slackChannels: [{ id: 'C1', name: 'alerts' }] as ProductProfile['slackChannels'] });
    const since: number[] = [];
    const deps = (counts: Awaited<ReturnType<SelfTestDeps['slack']>>) => ({
      profiles: async () => [withChannel],
      now: () => NOW,
      slack: async (_profile: ProductProfile, from: number) => {
        since.push(from);
        return counts;
      },
    });
    expect((await checkSlack(deps({ ok: true, counts: {}, channels: 1 }))).outcome.kind).toBe('ok');
    expect(since).toEqual([NOW - 60 * MIN]);
    expect(
      (await checkSlack(deps({ ok: false, reason: 'not_connected', detail: 'No Slack connector.' }))).outcome.kind,
    ).toBe('skipped');
    // A read tool set to ask first is a setting, not an outage
    expect(
      (await checkSlack(deps({ ok: false, reason: 'asks_first', detail: 'The Slack tool asks first.' }))).outcome.kind,
    ).toBe('skipped');
    expect((await checkSlack(deps({ ok: false, reason: 'needs_sign_in', detail: 'Sign in again.' }))).outcome).toEqual({
      kind: 'failed',
      reason: 'Sign in again.',
    });
    expect(
      (await checkSlack({ ...deps({ ok: true, counts: {}, channels: 1 }), profiles: async () => [profile()] })).outcome
        .kind,
    ).toBe('skipped');
  });

  it('calls the product API root with its saved token', async () => {
    const api = profile({ agentApi: { kind: 'suture-agent-v1', baseUrl: 'https://product.example' } });
    const used: string[] = [];
    const deps = (ok: boolean, token: string | null = 'tok') => ({
      profiles: async () => [api],
      productToken: async () => token,
      productClient: (baseUrl: string) => {
        used.push(baseUrl);
        return {
          check: async () =>
            ok
              ? ({ ok: true, value: true } as const)
              : ({ ok: false, reason: 'unauthorized', detail: 'The token was refused.' } as never),
        };
      },
    });
    expect((await checkProductApi(deps(true))).outcome.kind).toBe('ok');
    expect(used).toEqual(['https://product.example']);
    expect((await checkProductApi(deps(false))).outcome).toEqual({ kind: 'failed', reason: 'The token was refused.' });
    expect((await checkProductApi(deps(true, null))).outcome.kind).toBe('failed');
    expect((await checkProductApi({ ...deps(true), profiles: async () => [profile()] })).outcome.kind).toBe('skipped');
  });

  it('runs every active check once', async () => {
    const results = await runSelfTest({
      whatsapp: async () => whatsapp({}),
      drive: async () => null,
      profiles: async () => [],
      slack: async () => ({ ok: true, counts: {}, channels: 0 }),
      productToken: async () => null,
      productClient: () => ({ check: async () => ({ ok: true, value: true }) as const }),
      now: () => NOW,
    });
    expect(results.map(result => result.id)).toEqual(['whatsapp', 'drive', 'slack', 'product_api']);
  });
});

describe('several workspaces', () => {
  it('checks every product, and one broken product is broken', async () => {
    const a = profile({ workspaceId: 'a', agentApi: { kind: 'suture-agent-v1', baseUrl: 'https://a.example' } });
    const b = profile({ workspaceId: 'b', agentApi: { kind: 'suture-agent-v1', baseUrl: 'https://b.example' } });
    const checked: string[] = [];
    const outcome = await checkProductApi({
      profiles: async () => [a, b],
      productToken: async () => 'tok',
      productClient: baseUrl => ({
        check: async () => {
          checked.push(baseUrl);
          return baseUrl.includes('b.')
            ? ({ ok: false, reason: 'unauthorized', detail: 'The token was refused.' } as never)
            : ({ ok: true, value: true } as const);
        },
      }),
    });
    expect(checked).toEqual(['https://a.example', 'https://b.example']);
    expect(outcome.outcome).toEqual({ kind: 'failed', reason: 'The token was refused.' });
  });
});
