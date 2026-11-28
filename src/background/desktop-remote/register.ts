// The Ava desktop app's chat, relayed through Ava Brain (docs/desktop-app.md, D1): the poll, the chat hook.
import { db, localDay, personalityStore, threadStore, workspaceStore } from '@extension/storage';
import type { AgentTaskState, KnowledgeItem, RunRecord, ThreadRecord } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { toAppError } from '@extension/shared';
import { DESKTOP_TEXT_MAX } from '@src/shared/lib/protocol/companion';
import { companionClient } from '../companion/client';
import { brainSettingsStore } from '../companion/state';
import { createLogger } from '../log';
import { services } from '../registry/services';
import { agentSpend } from '../agents/budget';
import { agentService } from '../agents/instance';
import { waitsFor } from '../agents/service';
import { allPersonalities } from '@extension/storage';
import { AgentsRelay, buildAgentsSnapshot } from './agents';
import { DEFAULT_DESKTOP_REMOTE_STATE, DesktopBridge } from './bridge';
import type { DesktopRemoteState } from './bridge';

const logger = createLogger('DesktopRemote');

// The window waits on this: a couple of seconds at most before "working" shows
const POLL_MS = 2000;

const stateStorage = createStorage<DesktopRemoteState>('desktop-remote-state', DEFAULT_DESKTOP_REMOTE_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

const getState = async (): Promise<DesktopRemoteState> => ({
  ...DEFAULT_DESKTOP_REMOTE_STATE,
  ...(await stateStorage.get()),
});

export const desktopBridge = new DesktopBridge({
  inbox: async () => (await companionClient.desktopInbox()).messages,
  ack: async ids => {
    await companionClient.desktopAck(ids);
  },
  reply: async ({ chatId, kind, text }) => {
    await companionClient.desktopReply({
      requestId: crypto.randomUUID(),
      chatId,
      kind,
      text: text.slice(0, DESKTOP_TEXT_MAX),
    });
  },
  getThread: id => threadStore.get(id),
  messages: id => threadStore.messages(id),
  startTurn: (threadId, text) => services().threads.send({ threadId, text, origin: 'desktop' }),
  getState,
  updateState: async changes => stateStorage.set({ ...(await getState()), ...changes }),
  warn: (message, error) => logger.warning(message, toAppError(error).kind),
});

// The Agents screen of the desktop app (#38): the picture of the agents, and his clicks from the window
async function agentsSnapshot() {
  const agents = await db.agents.toArray();
  const openRuns = await db.runs.where('status').anyOf('queued', 'running', 'waiting_user').toArray();
  const lastRuns = new Map<string, RunRecord>();
  const spentToday = new Map<string, number>();
  for (const agent of agents) {
    const runs = await db.runs.where('agentId').equals(agent.id).toArray();
    const newest = runs.reduce<RunRecord | null>(
      (best, run) => (!best || run.startedAt > best.startedAt ? run : best),
      null,
    );
    if (newest) lastRuns.set(agent.id, newest);
    spentToday.set(agent.id, (await agentSpend(db, agent.id, localDay())).costUsd);
  }
  const waits = new Map<string, string>();
  for (const run of openRuns.filter(item => item.status === 'waiting_user')) {
    const steps = await db.runSteps.where('runId').equals(run.id).toArray();
    const threadId = steps.map(step => (step.state as Partial<AgentTaskState> | undefined)?.threadId).find(Boolean);
    const thread = threadId ? await threadStore.get(threadId).catch(() => undefined) : undefined;
    if (thread) waits.set(run.id, waitsFor(thread.pendingRequest));
  }
  const kbItems = (await db.kbItems.toArray()) as KnowledgeItem[];
  const workspaces = new Map((await workspaceStore.list()).map(item => [item.id, item.name]));
  const personalities = new Map(
    allPersonalities(await personalityStore.getState()).map(item => [item.id, { name: item.name, icon: item.icon }]),
  );
  return buildAgentsSnapshot({
    agents,
    openRuns,
    lastRuns,
    jobs: await db.jobs.where('status').equals('scheduled').toArray(),
    waits,
    kbItems,
    workspaces,
    personalities,
    spentToday,
  });
}

const agentsRelay = new AgentsRelay({
  snapshot: agentsSnapshot,
  push: snapshot => companionClient.desktopAgentsPush(snapshot),
  done: async results => {
    await companionClient.desktopAgentsDone(results);
  },
  now: Date.now,
  // The same calls as the panel's buttons: his own click, in the app's window
  clicks: {
    setEnabled: (id, enabled) => agentService.setEnabled(id, enabled),
    run: id =>
      agentService.requestRun(id, { trigger: { type: 'manual', detail: 'desktop' }, attended: true, tainted: false }),
    confirm: id => agentService.confirm(id),
    discard: id => agentService.discard(id),
    update: (id, fields) => agentService.update(id, fields),
    saveDraft: args => agentService.saveDraft(args),
    get: id => db.agents.get(id),
  },
});

async function tick(): Promise<void> {
  if (!(await brainSettingsStore.getSettings()).paired) return;
  await desktopBridge.poll().catch(error => {
    const appError = toAppError(error);
    // Ava Brain closed, or an older Ava Brain without the desktop routes: the next tick tries again
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Desktop poll failed (${appError.kind})`);
    }
  });
  await agentsRelay.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Desktop agents failed (${appError.kind})`);
    }
  });
}

setInterval(() => void tick(), POLL_MS);

db.threads.hook('updating', (changes: Partial<ThreadRecord>, _key, before: ThreadRecord) => {
  if (!changes.status || before.origin !== 'desktop') return;
  setTimeout(() => {
    void desktopBridge.onThreadUpdate(before, changes).catch(error => logger.warning('Desktop answer not sent', error));
  });
});
