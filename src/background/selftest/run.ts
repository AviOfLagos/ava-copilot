import type { ProductProfile } from '@extension/storage';
import type { WhatsAppStatus } from '@src/shared/lib/protocol/companion';
import type { SutureClient } from '../growth/suture';
import type { SlackCounts } from '../rounds/slack';
import type { CheckOutcome, ConnectionId } from './health';

/**
 * The self-test's calls (#174): one harmless real call per connection, each read-only. Every dependency is passed in,
 * so the choices are tested without a network; register.ts passes the real ones. Nothing a call returns is kept,
 * only whether it worked.
 */

export interface SelfTestDeps {
  whatsapp: () => Promise<WhatsAppStatus>;
  // null when the Drive connector was never connected
  drive: () => Promise<{ ping(): Promise<void> } | null>;
  profiles: () => Promise<ProductProfile[]>;
  slack: (profile: ProductProfile, since: number) => Promise<SlackCounts>;
  productToken: (profile: ProductProfile) => Promise<string | null>;
  productClient: (baseUrl: string, token: string) => Pick<SutureClient, 'check'>;
  now: () => number;
}

export interface CheckResult {
  id: ConnectionId;
  outcome: CheckOutcome;
  // When the connection itself last worked, when it can say (WhatsApp's last message in or out)
  workedAt: number | null;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 160);

export async function checkWhatsApp(deps: Pick<SelfTestDeps, 'whatsapp'>): Promise<CheckResult> {
  const result = (outcome: CheckOutcome, workedAt: number | null = null): CheckResult => ({
    id: 'whatsapp',
    outcome,
    workedAt,
  });
  let status: WhatsAppStatus;
  try {
    status = await deps.whatsapp();
  } catch {
    return result({ kind: 'failed', reason: 'Ava Brain did not answer' });
  }
  const last = Math.max(status.lastInAt ?? 0, status.lastOutAt ?? 0) || null;
  if (status.state === 'not_linked') return result({ kind: 'skipped', reason: 'not linked' });
  if (status.state !== 'linked') {
    return result({
      kind: 'failed',
      reason: status.state === 'scan' ? 'waiting for the code to be scanned' : status.state,
    });
  }
  if (status.reconnect) return result({ kind: 'failed', reason: `reconnecting, try ${status.reconnect.attempt}` });
  return result({ kind: 'ok' }, last);
}

export async function checkDrive(deps: Pick<SelfTestDeps, 'drive'>): Promise<CheckResult> {
  try {
    const drive = await deps.drive();
    if (!drive) return { id: 'drive', outcome: { kind: 'skipped', reason: 'not connected' }, workedAt: null };
    await drive.ping();
    return { id: 'drive', outcome: { kind: 'ok' }, workedAt: null };
  } catch (error) {
    return { id: 'drive', outcome: { kind: 'failed', reason: message(error) }, workedAt: null };
  }
}

/** Reads the last hour of the product's Slack channels: the same read the rounds make, kept short. */
export async function checkSlack(deps: Pick<SelfTestDeps, 'profiles' | 'slack' | 'now'>): Promise<CheckResult> {
  const profile = (await deps.profiles()).find(item => item.slackChannels.some(channel => channel.id));
  if (!profile) return { id: 'slack', outcome: { kind: 'skipped', reason: 'no Slack channel set' }, workedAt: null };
  try {
    const counts = await deps.slack(profile, deps.now() - 60 * 60_000);
    if (counts.ok) return { id: 'slack', outcome: { kind: 'ok' }, workedAt: null };
    const outcome: CheckOutcome =
      counts.reason === 'not_connected' || counts.reason === 'no_channels'
        ? { kind: 'skipped', reason: counts.detail }
        : { kind: 'failed', reason: counts.detail };
    return { id: 'slack', outcome, workedAt: null };
  } catch (error) {
    return { id: 'slack', outcome: { kind: 'failed', reason: message(error) }, workedAt: null };
  }
}

/** The product's agent API root with its saved token: the API's own "cheap first call". */
export async function checkProductApi(
  deps: Pick<SelfTestDeps, 'profiles' | 'productToken' | 'productClient'>,
): Promise<CheckResult> {
  const profile = (await deps.profiles()).find(item => item.agentApi?.baseUrl);
  const result = (outcome: CheckOutcome): CheckResult => ({ id: 'product_api', outcome, workedAt: null });
  if (!profile?.agentApi) return result({ kind: 'skipped', reason: 'no product API set' });
  const token = await deps.productToken(profile).catch(() => null);
  if (!token) return result({ kind: 'failed', reason: 'no token saved for the product API' });
  try {
    const read = await deps.productClient(profile.agentApi.baseUrl, token).check();
    return result(read.ok ? { kind: 'ok' } : { kind: 'failed', reason: read.detail });
  } catch (error) {
    return result({ kind: 'failed', reason: message(error) });
  }
}

/** Every active check, one after another (they are few, and each is one light call). Meet is stamped on calls. */
export async function runSelfTest(deps: SelfTestDeps): Promise<CheckResult[]> {
  return [await checkWhatsApp(deps), await checkDrive(deps), await checkSlack(deps), await checkProductApi(deps)];
}
