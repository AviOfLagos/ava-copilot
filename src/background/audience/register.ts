// The audience builder (docs/audience-builder.md): one tick every five minutes runs at most one browser step per
// switched-on workspace, inside its active hours and caps. The Ava app's changes come through the workspaces sync
// (desktop-remote/workspaces-wire.ts); nothing else starts a step.
import { db } from '@extension/storage';
import { jobs, registerJobHandler } from '../jobs/runner';
import { createLogger } from '../log';
import { registerRecovery } from '../registry';
import { audienceEngine } from './live';

const logger = createLogger('Audience');

export const AUDIENCE_TICK_JOB = 'audience_tick';
const AUDIENCE_TICK_CRON = '*/5 * * * *';

registerJobHandler(AUDIENCE_TICK_JOB, async () => {
  try {
    await audienceEngine().tick();
  } catch (error) {
    logger.warning('The audience tick failed', error instanceof Error ? error.name : 'unknown');
  }
});

registerRecovery('audience', async () => {
  // Scheduled once; a tick missed while the browser was closed is not made up (it only paces)
  const existing = await db.jobs.where('key').equals(AUDIENCE_TICK_JOB).first();
  if (!existing || existing.cron !== AUDIENCE_TICK_CRON || existing.status === 'failed') {
    await jobs.schedule({ kind: AUDIENCE_TICK_JOB, key: AUDIENCE_TICK_JOB, cron: AUDIENCE_TICK_CRON });
  }
});
