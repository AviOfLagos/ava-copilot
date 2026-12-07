// Connection self-test (#174): a daily light check and his "Check now" in Settings, one harmless real call per
// connection; when each last worked shows in Settings and, when something is broken, in the morning brief. Plain
// code, no model. The record holds names, times and short reasons only (storage.local, `connectionHealth`).
import { z } from 'zod';
import { toAppError } from '@extension/shared';
import { db, getSecret, productApiTokenRef, productStore } from '@extension/storage';
import { registerBriefExtra } from '../brief/extras';
import { companionClient } from '../companion/client';
import { createSutureClient } from '../growth/suture';
import { jobs, registerJobHandler } from '../jobs/runner';
import { createLogger } from '../log';
import { driveClient } from '../recordings/service';
import { connectorStore } from '../integrations/instance';
import { answerOneOff, registerCommand, registerRecovery } from '../registry';
import { slackCounts } from '../rounds/slack';
import { briefMarkdown, DAILY_CRON, healthLines, MIN_GAP_MS, record } from './health';
import type { ConnectionHealth } from './health';
import { load, update } from './store';
import { runSelfTest } from './run';
import type { SelfTestDeps } from './run';

const logger = createLogger('SelfTest');
export const SELFTEST_JOB = 'connection_selftest';

const DEPS: SelfTestDeps = {
  whatsapp: async () => {
    try {
      return (await companionClient.whatsappStatus()).status;
    } catch (error) {
      // Never paired with Ava Brain: there is no WhatsApp here to test
      const appError = toAppError(error);
      if (appError.kind === 'auth' && /not paired/i.test(appError.message)) return null;
      throw error;
    }
  },
  drive: async () => {
    const connected = (await connectorStore.list()).some(
      item => item.catalogId === 'google_drive' && item.authKind === 'oauth' && item.status !== 'disabled',
    );
    if (!connected) return null;
    return (await driveClient()) ?? 'signed_out';
  },
  profiles: async () => Object.values(await productStore.all()),
  slack: (profile, since) => slackCounts(profile, since),
  productToken: profile => getSecret(productApiTokenRef(profile.workspaceId, profile.agentApi?.baseUrl ?? '')),
  productClient: (baseUrl, token) => createSutureClient(baseUrl, token),
  now: () => Date.now(),
};

let lastRunAt = 0;
let running: Promise<ConnectionHealth> | null = null;

/** Runs every check (one run at a time, and not twice within half a minute) and records what each found. */
export function runChecks(): Promise<ConnectionHealth> {
  if (running) return running;
  if (Date.now() - lastRunAt < MIN_GAP_MS) return load();
  running = (async () => {
    try {
      const results = await runSelfTest(DEPS);
      const now = Date.now();
      lastRunAt = now;
      return await update(health =>
        results.reduce((next, result) => record(next, result.id, result.outcome, now, result.workedAt), health),
      );
    } finally {
      running = null;
    }
  })();
  return running;
}

registerJobHandler(SELFTEST_JOB, async () => {
  await runChecks();
});

registerRecovery('selftest', async () => {
  // Scheduled once: scheduling again on every start would keep pushing the next run away
  const existing = await db.jobs.where('key').equals(SELFTEST_JOB).first();
  if (!existing || existing.cron !== DAILY_CRON || existing.status === 'failed') {
    await jobs.schedule({ kind: SELFTEST_JOB, key: SELFTEST_JOB, cron: DAILY_CRON });
  }
});

registerBriefExtra({
  id: 'connections',
  pending: async () => false,
  sections: async now => {
    const markdown = briefMarkdown(await load(), now);
    return markdown ? [{ title: 'Connections', markdown, workspaceId: null }] : [];
  },
});

function command<S extends z.ZodType>(type: string, schema: S, run: (input: z.infer<S>) => Promise<unknown>): void {
  registerCommand(type, schema, async (input, context) => {
    try {
      context.reply({ type: 'selftest_ok', requestId: context.requestId, result: await run(input) });
    } catch (error) {
      const appError = toAppError(error);
      logger.warning(`${type} failed (${appError.kind})`);
      context.reply({ type: 'error', requestId: context.requestId, error: appError.message });
    }
  });
}

const view = (health: ConnectionHealth) => ({ health, lines: healthLines(health, Date.now()) });
command('selftest_status', z.object({}), async () => view(await load()));
command('selftest_run', z.object({}), async () => view(await runChecks()));

// Only pages of the extension send these (Settings › Connection check), never a web page and never an agent
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (typeof message?.type !== 'string' || !message.type.startsWith('selftest_')) return;
  return answerOneOff(message, sendResponse);
});
