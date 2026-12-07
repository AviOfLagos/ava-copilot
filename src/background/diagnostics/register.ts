// The diagnostics ring (#177): what Settings asks for, and the sweep that finds do-once steps left at "started". A
// stuck step goes to the Inbox once: Approve lets it run again (it did not go through), Decline leaves it as it is
// (it may have gone through, and nothing repeats it). Plain code, no model.
import { z } from 'zod';
import { toAppError } from '@extension/shared';
import { db, onceStore } from '@extension/storage';
import { registerApprovalHandler } from '../inbox/approvals';
import { addInboxItem } from '../inbox/store';
import { jobs, registerJobHandler } from '../jobs/runner';
import { createLogger } from '../log';
import { answerOneOff, registerCommand, registerRecovery } from '../registry';
import { diagnosticSummary, isStuck } from './ring';
import { clearRing, forgetDiagnostic, loadRing, noteDiagnostic } from './store';

const logger = createLogger('Diagnostics');

export const STUCK_JOB = 'once_stuck_sweep';
const STUCK_CRON = '*/15 * * * *';
export const STUCK_PREFIX = 'oncestuck:';

/** Finds steps cut off before their result was recorded, notes each and asks him once in the Inbox. */
export async function sweepStuck(now = Date.now()): Promise<number> {
  const stuck = (await db.doOnce.where('startedAt').below(now).toArray()).filter(record => isStuck(record, now));
  for (const record of stuck) {
    noteDiagnostic('once_stuck', record.label, record.what);
    await addInboxItem({
      source: 'system',
      // Once per step: the Inbox keeps one item per external id
      externalId: `once-stuck:${record.key}`,
      kind: 'approval',
      title: `A step was cut off: ${record.label}`,
      body:
        'Ava started this and was stopped before she could see whether it went through. Check it, then choose: ' +
        'Approve if it did not happen (it may run again when the task is retried), Decline to leave it (nothing repeats it).',
      priority: 'normal',
      approval: { requestId: `${STUCK_PREFIX}${record.key}`, action: 'retry_once_step' },
    });
  }
  return stuck.length;
}

registerApprovalHandler(STUCK_PREFIX, async (requestId, approved) => {
  const key = requestId.slice(STUCK_PREFIX.length);
  const record = await onceStore.get(key);
  if (!record) return true;
  if (approved) await onceStore.fail(key, 'did not go through (said from the Inbox)');
  else await db.doOnce.update(key, { ackAt: Date.now() });
  await forgetDiagnostic('once_stuck', record.label);
  return true;
});

registerJobHandler(STUCK_JOB, async () => {
  await sweepStuck();
});

registerRecovery('diagnostics', async () => {
  const existing = await db.jobs.where('key').equals(STUCK_JOB).first();
  if (!existing || existing.cron !== STUCK_CRON || existing.status === 'failed') {
    await jobs.schedule({ kind: STUCK_JOB, key: STUCK_JOB, cron: STUCK_CRON });
  }
});

function command<S extends z.ZodType>(type: string, schema: S, run: (input: z.infer<S>) => Promise<unknown>): void {
  registerCommand(type, schema, async (input, context) => {
    try {
      context.reply({ type: 'diagnostics_ok', requestId: context.requestId, result: await run(input) });
    } catch (error) {
      const appError = toAppError(error);
      logger.warning(`${type} failed (${appError.kind})`);
      context.reply({ type: 'error', requestId: context.requestId, error: appError.message });
    }
  });
}

command('diagnostics_status', z.object({}), async () => diagnosticSummary(await loadRing(), Date.now()));
command('diagnostics_clear', z.object({}), async () => diagnosticSummary(await clearRing(), Date.now()));

// Only pages of the extension send these (Settings), never a web page and never an agent
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (typeof message?.type !== 'string' || !message.type.startsWith('diagnostics_')) return;
  return answerOneOff(message, sendResponse);
});
