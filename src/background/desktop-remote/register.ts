// The Ava desktop app's chat, relayed through Ava Brain (docs/desktop-app.md, D1): the poll, the chat hook.
import { db, localDay, personalityStore, threadStore, workspaceStore } from '@extension/storage';
import type { AgentTaskState, KnowledgeItem, RunRecord, ThreadRecord } from '@extension/storage';
import { createStorage } from '@extension/storage/lib/base/base';
import { StorageEnum } from '@extension/storage/lib/base/enums';
import { t } from '@extension/i18n';
import { toAppError } from '@extension/shared';
import { BROWSER_FRAME_MAX, DESKTOP_TEXT_MAX } from '@src/shared/lib/protocol/companion';
import { companionClient } from '../companion/client';
import { brainSettingsStore } from '../companion/state';
import { createLogger } from '../log';
import { services } from '../registry/services';
import { itemScope } from '../kb/scope';
import { agentService } from '../agents/instance';
import { waitsFor } from '../agents/service';
import { allPersonalities } from '@extension/storage';
import { AgentsRelay, buildAgentsSnapshot } from './agents';
import { DEFAULT_DESKTOP_REMOTE_STATE, DesktopBridge } from './bridge';
import type { DesktopRemoteState } from './bridge';
import { BrowserHandsWorker, DEFAULT_HANDS_STATE } from './hands';
import { brainAgentsSync } from './brain-sync';
import { modelsSync } from './models-wire';
import { connectionsSync } from './connections-wire';
import { avaConnectorsTick, avaConnectorsUnpaired } from './ava-connectors-wire';
import { workspacesSync } from './workspaces-wire';
import { skillsViewSync, workflowsViewSync } from './workflows-wire';
import { brainDataSync } from './brain-data';
import { brainKnowledgeSync } from './brain-knowledge-wire';
import { meetingsSync } from './meetings-wire';
import { settingsSync } from './settings-sync-stores';
import type { HandsState } from './hands';
import { captureSmall, FRAME_WIDTH, LiveDescriber, showTab } from './live';

const logger = createLogger('DesktopRemote');

// The window waits on this: a couple of seconds at most before "working" shows
const POLL_MS = 2000;
const FRAME_MS = 1000;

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
const handsStorage = createStorage<HandsState>('browser-hands-state', DEFAULT_HANDS_STATE, {
  storageEnum: StorageEnum.Local,
  liveUpdate: false,
});

// The app's live card (docs/desktop-tasks-browser.md, part 1)
const live = new LiveDescriber({
  getThread: id => threadStore.get(id),
  messages: id => threadStore.messages(id),
  isPaused: id => services().threads.isPausedRun(id),
  currentTab: id => services().threads.currentTabOf(id),
  tab: id => chrome.tabs.get(id).catch(() => undefined),
  capture: (windowId, tabId) => captureSmall(windowId, tabId),
  captureFrame: (windowId, tabId) => captureSmall(windowId, tabId, FRAME_WIDTH, BROWSER_FRAME_MAX),
  now: Date.now,
});

export const browserHands = new BrowserHandsWorker({
  pull: async () => {
    const reply = await companionClient.browserPull();
    return {
      tasks: reply.tasks,
      cancelled: reply.cancelled,
      commands: reply.commands,
      watched: reply.watched,
      answers: reply.answers,
    };
  },
  command: async (threadId, command) => {
    const thread = await threadStore.get(threadId);
    // Only a chat Ava Brain started: his clicks in the app never reach his own chats
    if (thread?.origin !== 'brain') return;
    if (command === 'show') {
      const tabId = services().threads.currentTabOf(threadId) ?? thread.boundTabIds[0];
      if (tabId !== undefined) await showTab(tabId);
      return;
    }
    services().threads.pauseRun(threadId, command === 'pause');
  },
  answer: async (threadId, requestId, approved) => {
    const thread = await threadStore.get(threadId);
    // Only a chat Ava Brain started: a click in the app never answers one of his own chats
    if (thread?.origin !== 'brain') return false;
    return services().threads.answer(threadId, requestId, approved);
  },
  settled: result => companionClient.browserRequestSettled(result),
  declinedNote: subject => t('gate_declinedByUser', [subject]),
  describe: id => live.describe(id),
  frame: id => live.frame(id),
  sendFrame: (id, frame) => companionClient.browserFrame({ id, frame }),
  progress: items => companionClient.browserProgress({ items }),
  done: request => companionClient.browserDone(request),
  startTask: text => services().threads.send({ threadId: null, text, origin: 'brain' }),
  stopTask: threadId => services().threads.cancel(threadId),
  getThread: id => threadStore.get(id),
  messages: id => threadStore.messages(id),
  getState: async () => ({ ...DEFAULT_HANDS_STATE, ...(await handsStorage.get()) }),
  setState: state => handsStorage.set(state),
  now: Date.now,
  warn: (message, error) => logger.warning(message, toAppError(error).kind),
});

const RECENT_RUNS_MS = 14 * 86_400_000;
async function agentsSnapshot() {
  const agents = await db.agents.toArray();
  const openRuns = await db.runs.where('status').anyOf('queued', 'running', 'waiting_user').toArray();
  // Read by index, never every run or usage event ever: the newest ended run of the last two weeks, today's usage
  const lastRuns = new Map<string, RunRecord>();
  const recent = await db.runs
    .where('startedAt')
    .above(Date.now() - RECENT_RUNS_MS)
    .filter(run => run.kind === 'agent' && run.endedAt !== null)
    .toArray();
  for (const run of recent) {
    const best = run.agentId ? lastRuns.get(run.agentId) : undefined;
    if (run.agentId && (!best || run.startedAt > best.startedAt)) lastRuns.set(run.agentId, run);
  }
  const spentToday = new Map<string, number>();
  for (const event of await db.usageEvents.where('day').equals(localDay()).toArray()) {
    if (event.agentId) spentToday.set(event.agentId, (spentToday.get(event.agentId) ?? 0) + (event.costUsd ?? 0));
  }
  const waits = new Map<string, string>();
  for (const run of openRuns.filter(item => item.status === 'waiting_user')) {
    const steps = await db.runSteps.where('runId').equals(run.id).toArray();
    const threadId = steps.map(step => (step.state as Partial<AgentTaskState> | undefined)?.threadId).find(Boolean);
    const thread = threadId ? await threadStore.get(threadId).catch(() => undefined) : undefined;
    if (thread) waits.set(run.id, waitsFor(thread.pendingRequest));
  }
  // Memory: each agent's own items by index, and only the newest team items (the count is counted, not loaded)
  const kbItems: KnowledgeItem[] = [];
  for (const agent of agents) {
    kbItems.push(...((await db.kbItems.where('agentId').equals(agent.id).toArray()) as KnowledgeItem[]));
  }
  const isTeam = (item: KnowledgeItem) => itemScope(item) === 'team';
  kbItems.push(
    ...((await db.kbItems.orderBy('sourceDate').reverse().filter(isTeam).limit(5).toArray()) as KnowledgeItem[]),
  );
  const teamCount = await db.kbItems.filter(isTeam).count();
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
    teamCount,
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
  if (!(await brainSettingsStore.getSettings()).paired) {
    // No longer paired: the app's connectors must not stay offered to the model
    await avaConnectorsUnpaired().catch(() => undefined);
    return;
  }
  await desktopBridge.poll().catch(error => {
    const appError = toAppError(error);
    // Ava Brain closed, or an older Ava Brain without the desktop routes: the next tick tries again
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Desktop poll failed (${appError.kind})`);
    }
  });
  // Ava Brain's own loop asks for a page only through this; an older Ava Brain answers not_found
  await browserHands.poll().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Browser tasks failed (${appError.kind})`);
    }
  });
  // The agents' schedules run from Ava Brain (D7c); an older Ava Brain answers not_found and they stay here
  await brainAgentsSync.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Agents not sent to Ava Brain (${appError.kind})`);
    }
  });
  // Models in the app (desktop-port, models); an older Ava Brain answers not_found
  await modelsSync.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Models not sent to Ava Brain (${appError.kind})`);
    }
  });
  // Connections in the app (desktop-port, connections); an older Ava Brain answers not_found
  await connectionsSync.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Connections not sent to Ava Brain (${appError.kind})`);
    }
  });
  // The app's own connectors, used here through Ava Brain (docs/desktop-app.md §7.13); an older one answers not_found
  await avaConnectorsTick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`The Ava app's connectors were not read (${appError.kind})`);
    }
  });
  // Workspaces, products and numbers in the app (desktop-port, wave 2); an older Ava Brain answers not_found
  await workspacesSync.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Workspaces not sent to Ava Brain (${appError.kind})`);
    }
  });
  // Workflows and Skills in the app (desktop-port, wave 2); an older Ava Brain answers not_found
  for (const [sync, what] of [
    [workflowsViewSync, 'Workflows'],
    [skillsViewSync, 'Skills'],
  ] as const) {
    await sync.tick().catch(error => {
      const appError = toAppError(error);
      if (appError.kind !== 'network' && appError.kind !== 'not_found') {
        logger.warning(`${what} not sent to Ava Brain (${appError.kind})`);
      }
    });
  }
  // His data kept current after his first import, and his edits from the window applied (docs/desktop-port.md §3)
  await brainDataSync.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`His data not kept current in Ava Brain (${appError.kind})`);
    }
  });
  // The files and links he added in the Ava app, into this knowledge base; an older Ava Brain answers not_found
  await brainKnowledgeSync.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Files from the Ava app not taken (${appError.kind})`);
    }
  });
  // His finished meetings, to read and search in the Ava app, once he imported his data; an older Ava Brain answers not_found
  await meetingsSync.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Meetings not sent to Ava Brain (${appError.kind})`);
    }
  });
  // One set of settings with the Ava app; an older Ava Brain answers not_found and nothing is shared
  await settingsSync.tick().catch(error => {
    const appError = toAppError(error);
    if (appError.kind !== 'network' && appError.kind !== 'not_found') {
      logger.warning(`Settings not shared with Ava Brain (${appError.kind})`);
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
// A watched card's picture, about once a second; it does nothing while no card is watched
setInterval(() => void browserHands.frames().catch(() => undefined), FRAME_MS);
// Wakes the service worker after Chrome put it to sleep, so Ava Brain finds the browser again without a click
const KEEPALIVE_ALARM = 'desktop-remote-keepalive';
void chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === KEEPALIVE_ALARM) void tick();
});

db.threads.hook('updating', (changes: Partial<ThreadRecord>, _key, before: ThreadRecord) => {
  if (!changes.status) return;
  if (before.origin === 'brain') {
    setTimeout(() => {
      void browserHands
        .onThreadUpdate(before, changes)
        .catch(error => logger.warning('Browser task answer not sent', error));
    });
    return;
  }
  if (before.origin !== 'desktop') return;
  setTimeout(() => {
    void desktopBridge.onThreadUpdate(before, changes).catch(error => logger.warning('Desktop answer not sent', error));
  });
});
