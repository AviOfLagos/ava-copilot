import { audienceStore } from '@extension/storage';
import { agentService } from '../agents/instance';
import { addInboxItem } from '../inbox/store';
import type { CommandDeps } from './commands';
import { browserDriver, draftReply, ensureAudienceAgent, openForUser, profileFromWords, voiceOf } from './driver';
import { AudienceEngine } from './engine';

/** The audience builder with the real browser, store, models and Inbox (the tests use their own). */

export const audienceCommandDeps = (): CommandDeps => ({
  store: audienceStore,
  now: Date.now,
  ensureAgent: ensureAudienceAgent,
  profileFromWords,
  openForUser,
  stopRun: runId => agentService.cancelRun(runId),
});

let engine: AudienceEngine | null = null;

export function audienceEngine(): AudienceEngine {
  engine ??= new AudienceEngine({
    store: audienceStore,
    driver: browserDriver,
    ensureAgent: async workspaceId => ensureAudienceAgent(workspaceId, (await audienceStore.get(workspaceId)).agentId),
    draftReply,
    voiceOf,
    tell: async item => {
      await addInboxItem({
        source: 'system',
        externalId: item.key,
        kind: 'alert',
        title: item.title,
        body: item.body,
        priority: item.urgent ? 'high' : 'normal',
        workspaceId: item.workspaceId,
      });
    },
  });
  return engine;
}
