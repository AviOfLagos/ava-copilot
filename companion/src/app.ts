import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import type { BlockedReport } from './security/paths';
import { join } from 'node:path';
import { ArtifactStore, StudioKeys } from './artifacts/store';
import { PairingStore } from './auth/pairing';
import { ApprovalLedger } from './sessions/guard';
import { currentBuild, snapshotBeforeUpdate } from './backup/before-update';
import { backupRoutes } from './backup/routes';
import { MacCalendarReader } from './calendar/macos';
import { calendarRoutes } from './calendar/routes';
import { BackupSecrets, securityKeychain } from './backup/secrets';
import type { KeychainAdapter } from './backup/secrets';
import { BackupStore } from './backup/store';
import { recordingRoutes } from './recordings/routes';
import { RecordingFiles } from './recordings/store';
import { createGhRunner } from './cli/gh';
import { privateDir } from './config';
import type { BrainConfig } from './config';
import { BrainServer } from './http/server';
import type { Logger } from './log';
import { createLogger } from './log';
import { McpManager } from './mcp/manager';
import { MailLimits } from './connectors/mail-limits';
import { ConnectorHub } from './connectors/hub';
import type { ConnectorConnect } from './connectors/hub';
import { brainConnectorsRoutes } from './connectors/routes';
import { ConnectorSecrets } from './connectors/secrets';
import { BrainConnectorsStore } from './connectors/store';
import type { McpConnect } from './mcp/manager';
import { MeetBot } from './meet/bot';
import { obsidianRoutes } from './obsidian/routes';
import { ObsidianVaults } from './obsidian/vault';
import type { MeetBotDeps } from './meet/bot';
import { brainRoutes } from './routes';
import { SandboxManager } from './sandbox/manager';
import { hostToolEnv, runProcess } from './sandbox/process';
import { AppError, fail } from './errors';
import { BRAIN_CONNECTOR_CALLBACK_PATH, BRAIN_DATA_KINDS } from '@protocol';
import type { ConnectionFix, MacApp } from '@protocol';
import type { ProcessRunner } from './sandbox/process';
import { EveEngine } from './sessions/eve';
import type { SessionEngine } from './sessions/eve';
import { ProfileRegistry } from './sessions/registry';
import { findBrowser } from './meet/browser';
import { baileysDriver } from './whatsapp/baileys';
import type { WaDriverFactory } from './whatsapp/driver';
import { WhatsAppService } from './whatsapp/service';
import { createKeyStore } from './workflows/keys';
import type { KeyStore } from './workflows/keys';
import { MacWorkflows } from './workflows/service';
import { traceRoutes } from './traces/routes';
import { TraceStore } from './traces/store';
import { DesktopChannel } from './desktop/channel';
import { DesktopAgents, desktopAgentRoutes } from './desktop/agents';
import { desktopRoutes } from './desktop/routes';
import { chatsRoutes } from './chats/routes';
import { Activity } from './activity/record';
import { askRecorder, InteractionsStore } from './interactions/store';
import { interactionsRoutes } from './interactions/routes';
import { Questions } from './interactions/questions';
import { Helpers } from './helpers/manager';
import { helpersRoutes } from './helpers/routes';
import { HelpersStore } from './helpers/store';
import { shownHelpers } from './helpers/view';
import { PermissionsStore } from './permissions/store';
import { permissionsRoutes } from './permissions/routes';
import { ChatsStore } from './chats/store';
import { ListenModels } from './voice/models';
import { LiveTokens } from './voice/live-token';
import { voiceRoutes } from './voice/routes';
import { Transcriber } from './voice/transcribe';
import { Speech } from './voice/speak';
import { TurnDetector } from './voice/turn';
import { writeDesktopToken, writeKeysToken } from './desktop/token';
import { KeysDesk } from './keys/desk';
import { gitHubIssues, GITHUB_TOKEN_REF } from './reports/github';
import { SelfReports } from './reports/reports';
import { reportsRoutes } from './reports/routes';
import { keysRoutes } from './keys/routes';
import type { MacWorkflowsDeps } from './workflows/service';
import { publicOnlyFetch } from './workflows/publicFetch';
import { AvaStore } from './assistant/store';
import { BrowserHands } from './assistant/capabilities/browser';
import { BrowserFrames } from './assistant/capabilities/browser-frames';
import { BrowserRequests } from './interactions/browser';
import { Capabilities } from './assistant/capabilities/capability';
import { classifyFailure } from './assistant/failure';
import { ClaudeCodeCli } from './models/claude-code';
import { Assistant, plainTurnError, turnErrorFix } from './assistant/loop';
import { Approvals } from './assistant/approvals';
import type { AssistantDeps } from './assistant/loop';
import { assistantRoutes } from './assistant/routes';
import { AgentStore } from './agents/store';
import { AgentRunner } from './agents/runner';
import { AgentDmStore } from './agents/dms';
import { Team, teamRoutes } from './agents/team';
import { JobRunner } from './jobs/runner';
import { jobRoutes } from './jobs/routes';
import { JobStore, jobIdOf } from './jobs/store';
import { todayRoutes } from './today/routes';
import { diagnosticsRoutes, stuckJobs } from './diagnostics/routes';
import { findConnectionProblems, findRunProblems, findStuckProblems, findVoiceProblems } from './diagnostics/findings';
import { DIAGNOSE_EVERY_MS, FindingsBook, SelfDiagnosis } from './diagnostics/selfdiag';
import { VoiceTrace } from './diagnostics/voice-trace';
import { DiagnosticsRing } from './diagnostics/ring';
import { runLogRoutes } from './runs/routes';
import { RunLog } from './runs/store';
import { agentRoutes, brainAgentsSource } from './agents/routes';
import { DataStore } from './data/store';
import { dataRoutes } from './data/routes';
import { ModelsStore } from './models/store';
import { ModelWatch } from './models/health';
import { checkModel, modelsRoutes } from './models/routes';
import { workViewRoutes } from './data/views';
import { knowledgeRoutes } from './knowledge/routes';
import { ChatLearner, LEARN_TICK_MS } from './memory/learn';
import { MemoryBook } from './memory/book';
import { KnowledgeSources } from './knowledge/sources';
import { meetingRoutes } from './meetings/routes';
import { MeetingStore } from './meetings/store';
import { SettingsStore } from './settings/store';
import { runBrainSettingsMigrations } from './settings/migrate';
import { settingsRoutes } from './settings/routes';
import { connectionsRoutes } from './connections/routes';
import { CALENDAR_PRIVACY_PANE, ConnectionHealthWatch } from './connections/health';
import { whatsappViewRoutes } from './whatsapp-view/routes';
import { ConnectionsStore } from './connections/store';
import { workspacesRoutes } from './workspaces/routes';
import { WorkspacesStore } from './workspaces/store';
import { skillsStore, workflowsStore, workflowsViewRoutes } from './workflows-view/routes';
import { followRedirects, SkillsService } from './skills/service';
import { SkillFinder } from './skills/find';
import { skillsRoutes } from './skills/routes';
import type { SkillsForAva } from './skills/tools';
import { twinRoutes } from './twin/routes';
import { hostPerson, TwinService } from './twin/service';

/** Stand-ins for tests: process runner, MCP connector, clock, network, session engine. */
export interface BrainDeps {
  // This build's identity, for the copy of ava.db taken before a new build first opens it (backup/before-update.ts)
  build?: string;
  log?: Logger;
  run?: ProcessRunner;
  connectMcp?: McpConnect;
  // Tests give a fake for Ava's own connectors
  connectConnector?: ConnectorConnect;
  keys?: KeyStore;
  now?: () => number;
  fetch?: MacWorkflowsDeps['fetch'];
  lookup?: MacWorkflowsDeps['lookup'];
  // null: no agent sessions; undefined: eve
  engine?: SessionEngine | null;
  // Ava's meeting browser: how it is found and started, and how fast the call page is read
  meet?: Partial<Pick<MeetBotDeps, 'launch' | 'findBrowser' | 'pollMs' | 'lobbyTimeoutMs' | 'admissionTimeoutMs'>>;
  // Ava on WhatsApp: the WhatsApp client (Baileys unless a stand-in is given)
  whatsappDriver?: WaDriverFactory;
  // Where the backup key is kept (the macOS Keychain unless a stand-in is given)
  keychain?: KeychainAdapter;
  // Obsidian: the home folder and Obsidian's vault list (tests give fixtures, never the user's own)
  home?: string;
  obsidianConfig?: string;
  // System folders refused as vaults: tests narrow it, since their temporary folders are under /private
  obsidianSystemRoots?: string[];
  // The platform the Mac's Calendar is read on (tests pass 'darwin' with a fake runner)
  platform?: NodeJS.Platform;
  // Ava's own loop: tests give a scripted model instead of the one set in Settings
  assistantModelFor?: AssistantDeps['modelFor'];
  // Tests give a fake `claude` CLI
  claudeCode?: AssistantDeps['claudeCode'];
}

export type Brain = Awaited<ReturnType<typeof createBrain>>;

/** Puts Ava Brain together. Nothing listens or starts until start(). */
export async function createBrain(config: BrainConfig, deps: BrainDeps = {}) {
  privateDir(config.dataDir);
  const log = deps.log ?? createLogger({ app: 'avi-brain' });
  const now = deps.now ?? Date.now;
  const run = deps.run ?? runProcess;
  const internalSecret = randomBytes(32).toString('base64url');
  const pairing = new PairingStore(config.dataDir, now);
  const desktopToken = await writeDesktopToken(config.dataDir);
  const keysToken = await writeKeysToken(config.dataDir);
  const desktop = new DesktopChannel(now);
  const keysDesk = new KeysDesk(now);
  const server = new BrainServer({
    host: config.host,
    port: config.port,
    pairing,
    internalSecretHash: createHash('sha256').update(internalSecret).digest('hex'),
    desktopSecretHash: desktopToken.hash,
    keysSecretHash: keysToken.hash,
    log,
  });
  const keys = deps.keys ?? createKeyStore({ run });
  const sandbox = new SandboxManager({ run, image: config.sandboxImage, dataDir: config.dataDir, log, now });
  const gh = createGhRunner({ run, log });
  const mcp = new McpManager({ configPath: join(config.dataDir, 'mcp.json'), log, connect: deps.connectMcp });
  const artifacts = new ArtifactStore({ dataDir: config.dataDir, sandbox, log, now });
  const studio = new StudioKeys(now);
  const workflows = new MacWorkflows({
    dataDir: config.dataDir,
    sandbox,
    keys,
    log,
    fetch: deps.fetch,
    lookup: deps.lookup,
  });
  const registry = new ProfileRegistry(config.dataDir, keys);
  const meet = new MeetBot({ dataDir: config.dataDir, log: log.child({ part: 'meet' }), now, ...deps.meet });
  // A protected file or folder refused by knowledge, WhatsApp or the twin: a line in his permission log in Settings
  const blocked: BlockedReport = (place, path, why) => {
    const home = deps.home ?? homedir();
    const shown = path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
    permissionsStore.log({
      conversation: place === 'whatsapp' ? 'wa:files' : place,
      tool: `${place}_file`,
      summary: `Blocked ${shown}: ${why}`,
      outcome: 'not-done',
      reason: 'protected',
    });
  };
  const whatsapp = new WhatsAppService({
    blocked,
    dataDir: config.dataDir,
    log: log.child({ part: 'whatsapp' }),
    driver: deps.whatsappDriver ?? baileysDriver(log.child({ part: 'whatsapp' })),
    findBrowser: () => findBrowser(),
    // The folders he shares must be inside it (tests give their own)
    home: deps.home,
    now,
    // A suggestion for a group's workspace only; he confirms it
    workspaces: () =>
      (workspacesStore.mirror()?.mirror.workspaces ?? []).map(({ id, name, keywords }) => ({ id, name, keywords })),
  });
  const engine =
    deps.engine === undefined
      ? new EveEngine({
          packageDir: config.packageDir,
          // Inside an app bundle the package is signed and read-only: eve works in the data folder
          workDir: /\.app\//.test(config.packageDir) ? join(config.dataDir, 'eve') : undefined,
          log,
          internalUrl: () => `${server.selfOrigin}/internal`,
          internalSecret,
        })
      : deps.engine;
  const backups = new BackupStore({ dataDir: config.dataDir, log: log.child({ part: 'backup' }), now });
  const backupSecrets = new BackupSecrets({
    dir: backups.dir,
    keychain: deps.keychain ?? securityKeychain({ run }),
    log: log.child({ part: 'backup' }),
    now,
  });
  const vaults = new ObsidianVaults({
    dataDir: config.dataDir,
    log: log.child({ part: 'obsidian' }),
    home: deps.home,
    obsidianConfig: deps.obsidianConfig,
    systemRoots: deps.obsidianSystemRoots,
    now,
  });
  const calendar = new MacCalendarReader({
    run,
    log: log.child({ part: 'calendar' }),
    platform: deps.platform,
    dataDir: config.dataDir,
  });
  calendar.warmUp();
  const MAC_APP_NAMES: Record<MacApp, string> = { ollama: 'Ollama', lmstudio: 'LM Studio' };
  const openApp = async (app: MacApp) => {
    if ((deps.platform ?? process.platform) !== 'darwin') fail('unavailable', 'Opening an app works on a Mac only.');
    const result = await run('/usr/bin/open', ['-a', MAC_APP_NAMES[app]], { env: hostToolEnv(), timeoutMs: 15_000 });
    if (result.code !== 0) fail('unavailable', `${MAC_APP_NAMES[app]} is not installed on this Mac.`);
  };
  const startedAt = now();
  server.add(...backupRoutes({ backups, secrets: backupSecrets }));
  server.add(
    ...recordingRoutes({
      recordings: new RecordingFiles({
        dataDir: config.dataDir,
        home: deps.home,
        log: log.child({ part: 'recordings' }),
        now,
      }),
    }),
  );
  server.add(...obsidianRoutes({ vaults }));
  server.add(...calendarRoutes({ calendar }));
  const traces = new TraceStore({
    dataDir: config.dataDir,
    log: log.child({ part: 'traces' }),
    now,
    enabled: process.env.AVA_TRACES !== 'off',
  });
  server.add(...traceRoutes({ traces }));
  // Before the stores open ava.db and add what a new build needs: a copy of his data as it was
  snapshotBeforeUpdate({ dataDir: config.dataDir, build: deps.build ?? currentBuild(), log, now });
  const avaStore = new AvaStore(config.dataDir);
  // What fails quietly, kept as kinds and names for Settings and Ava Keys' get_status (#177)
  const diagnostics = new DiagnosticsRing({ dataDir: config.dataDir, now });
  // Where a conversation of Ava's own loop is: the window's chat (dc_…) or his WhatsApp chat (wa:<chat>)
  // A send that failed, not one with nowhere to go: no WhatsApp chat linked is not a problem to show (#177)
  const tellFailed = (name: string) => (error: unknown) => {
    if (AppError.isInstance(error) && error.kind === 'unavailable') return;
    diagnostics.note('tell_failed', name);
  };
  const tell = async (conversation: string, text: string) => {
    if (/^dc_/.test(conversation)) desktop.reply(conversation, 'ask', text);
    else if (conversation === WhatsAppService.CONVERSATION) await whatsapp.sendToOwner(text);
    // An agent's run (ag:…): he is told on WhatsApp when it is linked; the panel shows it in Chrome anyway
    else if (/^ag:/.test(conversation))
      await whatsapp.sendToOwner(text).catch(tellFailed('An agent’s notice on WhatsApp'));
  };
  // A browser task waiting for his click: the app's window says so (its conversations are the window's chats)
  // Set below, once the loop exists: a job's browser task waiting for his click is said on the job
  let jobRunner: JobRunner | null = null;
  // The last picture of each ended browser task, kept with its chat (docs/agent-ui/spec.md §3.5)
  const browserFrames = new BrowserFrames(avaStore.database);
  const browserHands = new BrowserHands(
    now,
    (conversation, what) => {
      const jobId = jobIdOf(conversation);
      if (jobId) {
        jobRunner?.waiting(jobId, what);
        return;
      }
      // The window frames it itself; on WhatsApp it is said in full
      if (/^dc_/.test(conversation)) desktop.reply(conversation, 'needs_click', what);
      else
        tell(conversation, `A browser task waits for your click in Ava’s panel in your browser: ${what}`).catch(
          tellFailed('A browser click waiting, on WhatsApp'),
        );
    },
    ended => browserFrames.keep(ended),
  );
  const capabilities = new Capabilities();
  capabilities.register(browserHands.capability());
  // Ava's own connectors (docs/desktop-app.md §7.12): his sign-ins encrypted under a Keychain key
  const isMac = (deps.platform ?? process.platform) === 'darwin';
  const connectorHub = new ConnectorHub({
    store: new BrainConnectorsStore(avaStore.database),
    diagnostics,
    secrets: new ConnectorSecrets({ keys, persist: isMac }),
    log: log.child({ part: 'connectors' }),
    redirectUrl: () => `${server.selfOrigin}${BRAIN_CONNECTOR_CALLBACK_PATH}`,
    openUrl: async url => {
      if (!isMac) fail('unavailable', 'Opening the sign-in page works on a Mac only.');
      const result = await run('/usr/bin/open', [url], { env: hostToolEnv(), timeoutMs: 15_000 });
      if (result.code !== 0) fail('unavailable', 'The sign-in page did not open in your browser.');
    },
    connect: deps.connectConnector,
    // A program on this Mac (stdio) runs inside the same file fence as mcp.json's servers
    fence: { dataDir: config.dataDir },
    mail: new MailLimits(config.dataDir, now),
    now,
  });
  server.add(...brainConnectorsRoutes({ hub: connectorHub }));
  // Every ask of a window chat is kept, with what became of it (docs/agent-ui/spec.md §3.1)
  const interactions = new InteractionsStore(avaStore.database, now);
  // A browser step that waits for him, as a card in its chat (docs/agent-ui/spec.md §3.5)
  const browserRequests = new BrowserRequests({
    interactions,
    canAnswer: () => browserHands.canAnswer(),
    send: (taskId, requestId, approved) => browserHands.answerRequest(taskId, requestId, approved),
    now,
  });
  browserHands.setRequests({
    opened: (task, request) => browserRequests.opened(task, request),
    ended: taskId => browserRequests.taskEnded(taskId),
  });
  const approvals = new Approvals({
    tell,
    now,
    record: askRecorder(interactions),
  });
  // His knowledge, people, tasks and Inbox, imported from the extension on his click (D7d)
  const dataStore = new DataStore(avaStore.database);
  // What Ava remembers about him: one memory with the extension's (docs/desktop-knowledge-memory.md)
  const settingsStore = new SettingsStore(avaStore.database);
  // This build's settings ledger, before any route or store reads a setting (docs/settings.md)
  await runBrainSettingsMigrations({ db: avaStore.database, dataDir: config.dataDir, log, now });
  const workspacesStore = new WorkspacesStore(avaStore.database);
  const workspaceList = () =>
    (workspacesStore.mirror()?.mirror.workspaces ?? []).map(workspace => ({ id: workspace.id, name: workspace.name }));
  const memoryBook = new MemoryBook({
    settings: settingsStore,
    notes: avaStore,
    workspaceNames: () => Object.fromEntries(workspaceList().map(workspace => [workspace.id, workspace.name])),
    now,
  });
  // The window's chats: list, names, a model each, summaries (docs/desktop-chat-parity.md)
  const chatsStore = new ChatsStore(avaStore.database);
  // What Ava did and needs, for Tasks, Today and the Inbox (#434)
  const activity = new Activity(dataStore);
  // His permissions: a mode, a rule per tool and the log (docs/desktop-chat-parity.md, PR 2)
  const permissionsStore = new PermissionsStore(avaStore.database, now);
  // One content-free line per model run, always on and kept on this Mac (#179)
  const runLog = new RunLog(avaStore.database);
  // His answer to a question card whose turn ended (#434) starts the chat's next turn, as his words
  let startChatTurn:
    ((chatId: string, text: string, late: { kind: 'late'; own: string; tainted: boolean }) => void) | null = null;
  const questions = new Questions({
    store: interactions,
    now,
    resume: (chatId, text, late) => startChatTurn?.(chatId, text, { kind: 'late', ...late }),
  });
  // Ava's reports about herself to her repo (docs/self-reports.md), with her own token, never his
  const issues = gitHubIssues({
    token: () => keys.get(GITHUB_TOKEN_REF),
    fetch: (deps.fetch as typeof fetch | undefined) ?? fetch,
  });
  const selfReports = new SelfReports({
    dir: config.dataDir,
    client: async () => ((await keys.get(GITHUB_TOKEN_REF)) ? issues : null),
    tellOwner: text => whatsapp.sendToOwner(text),
    ownerNames: () => ['Avi'],
    now,
  });
  whatsapp.setGuestScreen((who, text, pause) => selfReports.guestWords(who, text, pause));
  server.add(...reportsRoutes({ reports: selfReports, keys, persist: isMac }));
  // Skills live in his browser; Ava Brain reads, checks and queues them (docs/skills.md). Links are read through
  // the public-only fetch, so a skill link can never reach this Mac's own services
  const skillsMirror = skillsStore(avaStore.database);
  const skillsFetch = followRedirects((deps.fetch as typeof fetch | undefined) ?? publicOnlyFetch());
  const skillsService = new SkillsService({ store: skillsMirror, fetch: skillsFetch, now });
  const skillsForAva: SkillsForAva = {
    service: skillsService,
    finder: new SkillFinder({ fetch: skillsFetch, now }),
    offered: new Map(),
  };
  const assistant = new Assistant({
    skills: skillsForAva,
    reports: selfReports,
    questions,
    memory: memoryBook,
    chats: chatsStore,
    permissions: permissionsStore,
    store: avaStore,
    data: dataStore,
    keys,
    capabilities,
    fetch: (deps.fetch as typeof fetch | undefined) ?? publicOnlyFetch(),
    approvals,
    connectors: connectorHub,
    people: {
      find: query => whatsapp.findPeople(query),
      check: number => void whatsapp.outreachCheck(number, 2),
      send: (number, name, text) => whatsapp.outreachRequest({ action: 'send', number, name, text }),
    },
    groups: {
      find: query => whatsapp.groupFind(query),
      change: request => whatsapp.groupList(request),
      workspaces: () => (workspacesStore.mirror()?.mirror.workspaces ?? []).map(({ id, name }) => ({ id, name })),
    },
    now,
    modelFor: deps.assistantModelFor,
    // His own Claude Code plan (docs/claude-code-model.md): the `claude` CLI on this Mac, tools off
    claudeCode:
      deps.claudeCode ??
      new ClaudeCodeCli({ workDir: join(config.dataDir, 'claude-code'), bin: process.env.AVA_CLAUDE_BIN || undefined }),
    runLog,
  });
  // Is the kept key still in the Keychain? Every status says what this read finds (#349)
  void assistant.modelKey().catch(() => null);
  // His written WhatsApp messages are answered by this loop once it has a model (D7b)
  whatsapp.setAssistant({
    ready: () => assistant.ready(),
    approve: (conversation, text) => assistant.approve(conversation, text),
    answer: (conversation, text) => assistant.answer(conversation, text),
    plainError: plainTurnError,
  });
  server.add(
    ...assistantRoutes({
      assistant,
      capabilities,
      browser: browserHands,
      browserFrames,
      browserRequests,
    }),
  );
  server.add(
    ...desktopRoutes({
      channel: desktop,
      whatsapp,
      version: config.version,
      startedAt,
      now,
      assistant,
      // Read only after start-up, when helpers and jobs exist
      working: () =>
        assistant.workingCount() +
        helpers.workingCount() +
        (jobRunner?.workingCount() ?? 0) +
        agentRunner.workingCount(),
    }),
  );
  // Ava's helpers (docs/agent-ui/spec.md §3.4): started by a window chat, never able to do more than it
  const helpers = new Helpers({
    store: new HelpersStore(avaStore.database, now),
    permissions: permissionsStore,
    approvals,
    run: run => assistant.runHelper(run),
    report: helper => assistant.helperReport(helper),
    now,
  });
  assistant.setHelpers(helpers);
  // Which of a chat's helpers have a request waiting for him
  const helpersWaiting = (chatId: string) => {
    const waiting = new Map<string, number>();
    for (const item of interactions.forChat(chatId)) {
      if (item.status !== 'open' || item.origin.kind !== 'helper' || !item.origin.id) continue;
      // Its oldest waiting request
      waiting.set(item.origin.id, Math.min(item.createdAt, waiting.get(item.origin.id) ?? item.createdAt));
    }
    return waiting;
  };
  const helperViews = (chatId: string) => {
    const mine = helpers.forChat(chatId);
    return mine.length ? shownHelpers(mine, helpersWaiting(chatId), now()) : [];
  };
  server.add(...helpersRoutes({ helpers, store: avaStore, waiting: helpersWaiting }));
  server.add(
    ...chatsRoutes({
      chats: chatsStore,
      assistant,
      channel: desktop,
      store: avaStore,
      interactions,
      questions,
      helpers,
      helperViews,
      onDelete: chatId => {
        browserFrames.deleteChat(chatId);
        // Its parked questions and its watch go with it (#434)
        questions.dropChat(chatId);
        const watch = jobStore.watching(chatId);
        if (watch) jobRunner?.command(watch.id, 'delete');
      },
      activity,
      onTurnStarter: start => {
        startChatTurn = (chatId, text, late) => start(chatId, text, late);
      },
      now,
    }),
  );
  server.add(
    ...interactionsRoutes({
      assistant,
      questions,
      browserRequests,
      interactions,
      chatTitle: chatId => chatsStore.meta(chatId).title,
    }),
  );
  server.add(...permissionsRoutes({ permissions: permissionsStore, assistant, pairing }));
  // Agents' schedules run here, with the browser closed (D7c)
  const agentStore = new AgentStore(avaStore.database);
  // Each agent's DM in the Inbox (#47)
  const agentDms = new AgentDmStore(avaStore.database);
  const agentRunner = new AgentRunner({
    store: agentStore,
    dms: agentDms,
    assistant,
    plainError: plainTurnError,
    log: log.child({ part: 'agents' }),
    now,
  });
  server.add(...agentRoutes({ runner: agentRunner }));
  // The team (#47): his DMs with each agent, and Ava routing a request to one by name or by what it is about
  const team = new Team({ store: agentStore, dms: agentDms, runner: agentRunner, now });
  server.add(...teamRoutes(team));
  assistant.setTeam(team);
  // Tasks Ava does on her own (docs/desktop-tasks-browser.md, part 2)
  const jobStore = new JobStore(avaStore.database);
  jobRunner = new JobRunner({
    store: jobStore,
    assistant,
    browserNeeded: conversation => browserHands.needed(conversation),
    closeTask: (taskId, at) => void dataStore.requestEdit({ kind: 'tasks', status: 'done' }, taskId, at),
    // A watch's news reaches its chat as the watch's words, read from outside: never as his (#434)
    watchReport: (job, text) => {
      if (!job.watch) return;
      const from = {
        kind: 'helper' as const,
        id: job.id,
        title: `Watch: ${job.watch.lookFor}`.slice(0, 80),
        readWeb: true,
      };
      if (!assistant.ready()) {
        chatsStore.addFromHelper(job.watch.chatId, from, text, now());
        return;
      }
      const chatId = job.watch.chatId;
      void assistant.answer(chatId, text, undefined, [], from).catch(() => {
        // The chat was deleted meanwhile (a watch starts only on a chat with messages), or the report is already kept
        const kept = chatsStore.messages(chatId);
        if (!kept.length || kept.some(message => message.from?.id === job.id && message.text === text)) return;
        chatsStore.addFromHelper(chatId, from, text, now());
      });
    },
    plainError: plainTurnError,
    needsFix: error => turnErrorFix(error) === 'model',
    classify: classifyFailure,
    // A job he gave on WhatsApp is answered there; the app shows its own notifications
    tell: (job, _event, text) => {
      if (job.origin === 'whatsapp')
        void whatsapp.sendToOwner(text.slice(0, 1500)).catch(tellFailed('A task’s result on WhatsApp'));
    },
    log: log.child({ part: 'jobs' }),
    now,
  });
  const jobs = jobRunner;
  assistant.setJobs({
    create: input => jobs.create(input),
    list: () => jobStore.list(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  server.add(...jobRoutes({ runner: jobs, store: jobStore }));
  server.add(...dataRoutes({ store: dataStore, now }));
  // Models in the app (docs/desktop-port.md §3): the extension's picture, his changes, Ava's model here
  // A key that stops working is found by a free check at start-up and daily, not by a failed task (#181)
  const modelWatch = new ModelWatch({
    assistant,
    settings: avaStore,
    fetch: (deps.fetch as typeof fetch | undefined) ?? globalThis.fetch,
    log: log.child({ part: 'model-check' }),
    now,
  });
  server.add(
    ...modelsRoutes({
      store: new ModelsStore(avaStore.database),
      assistant,
      now,
      fetch: (deps.fetch as typeof fetch | undefined) ?? globalThis.fetch,
      watch: modelWatch,
    }),
  );
  // His meeting notes; a meeting sent with only its workspace's name gets the id from the workspaces list (#429)
  const meetingStore = new MeetingStore(avaStore.database, name => {
    const wanted = name.trim().toLowerCase();
    return workspaceList().find(workspace => workspace.name.trim().toLowerCase() === wanted)?.id ?? null;
  });
  server.add(
    ...workViewRoutes({
      store: dataStore,
      now,
      meetings: meetingStore,
      queue: change => void workspacesStore.queue(change, now()),
      // Her requests waiting in a chat show in the Inbox too, and open that chat (#434)
      waiting: () => interactions.waiting(20).items,
    }),
  );
  // Self-diagnosis (#192): every area's rules, counted in the findings book, filed once when they keep coming back
  const voiceTrace = new VoiceTrace();
  const selfDiagnosis = new SelfDiagnosis({
    book: new FindingsBook({ dataDir: config.dataDir, log }),
    findings: () => {
      const at = now();
      return [
        ...findRunProblems(runLog.list(2000), at),
        ...findStuckProblems(stuckJobs(jobStore, at), at),
        ...findVoiceProblems(voiceTrace.list(), at),
        ...findConnectionProblems(connectionHealth.latest(), diagnostics.list(), at),
      ];
    },
    client: async () => ((await keys.get(GITHUB_TOKEN_REF)) ? issues : null),
    model: { complete: (prompt, signal) => assistant.complete(prompt, signal) },
    version: config.version,
    log,
    now,
  });
  server.add(...diagnosticsRoutes({ ring: diagnostics, jobs: jobStore, runs: runLog, selfDiagnosis, now }));
  server.add(...runLogRoutes({ runs: runLog }));
  server.add(
    ...todayRoutes({
      db: avaStore.database,
      data: dataStore,
      jobs: jobStore,
      now,
      modelHealth: () => modelWatch.latest(),
      activity,
    }),
  );
  // Ava learns from his quiet app chats: facts proposed, waiting for his OK in the Memory page
  const learner = new ChatLearner({
    chats: chatsStore,
    settings: avaStore,
    memory: memoryBook,
    ready: () => assistant.ready(),
    generate: (system, prompt) => assistant.quickAnswer(system, prompt),
    now,
    warn: message => log.warn(message),
  });
  let learnTimer: ReturnType<typeof setInterval> | null = null;
  // Ava's own tasks a week past their due day expire (#460); checked at start and every hour
  let expiryTimer: ReturnType<typeof setInterval> | null = null;
  let diagnoseTimer: ReturnType<typeof setInterval> | null = null;
  const expireTasks = () => {
    try {
      const expired = dataStore.expireTasks(now());
      if (expired) log.info('Expired overdue tasks', { count: expired });
    } catch (error) {
      log.warn('Could not expire overdue tasks', { error: (error as Error).message });
    }
  };
  // What he adds to his knowledge in the app: files, folders, links, and ~/Documents/Ava, watched
  const knowledgeSources = new KnowledgeSources({
    db: avaStore.database,
    data: dataStore,
    run,
    fetch: (deps.fetch as typeof fetch | undefined) ?? publicOnlyFetch(),
    now,
    home: deps.home,
    dataDir: config.dataDir,
    systemRoots: deps.obsidianSystemRoots,
    warn: message => log.warn(message),
    blocked,
  });
  server.add(
    ...knowledgeRoutes({
      data: dataStore,
      memory: memoryBook,
      workspaces: workspaceList,
      sources: knowledgeSources,
      learner,
      now,
    }),
  );
  // The twin (docs/twin): its own package and database; here only its place, Ava's model and Ava's People
  const twinService = new TwinService({
    dir: config.dataDir,
    home: deps.home,
    systemRoots: deps.obsidianSystemRoots,
    now,
    writer: { kind: () => assistant.modelKind(), write: (prompt, signal) => assistant.complete(prompt, signal) },
    people: () => dataStore.list('people').map(hostPerson),
    warn: message => log.warn(message),
    blocked,
  });
  server.add(...twinRoutes({ service: twinService }));
  // His meeting notes from the browser, to read and search in the window; they come once he imported his data
  server.add(
    ...meetingRoutes({
      store: meetingStore,
      imported: () => BRAIN_DATA_KINDS.some(kind => dataStore.importedAt(kind) !== null),
      now,
    }),
  );
  server.add(...settingsRoutes({ store: settingsStore, now }));
  // Connections in the app (docs/desktop-port.md §3): the extension's connectors and choices, and what runs here
  const connectionsStore = new ConnectionsStore(avaStore.database);
  // Whether each connection still works, and an Inbox item when one stops (#12)
  const connectionHealth = new ConnectionHealthWatch({
    sources: {
      mirror: () => connectionsStore.mirror()?.mirror ?? null,
      vaults: () => vaults.list(),
      calendar: () => calendar.status(),
      model: () => assistant.model().model,
      checkModel: async model =>
        checkModel(model, await assistant.modelKey(), (deps.fetch as typeof fetch | undefined) ?? globalThis.fetch),
      docker: () => sandbox.docker(),
      whatsapp: () => whatsapp.status(),
    },
    inbox: {
      dropped: (id, name, line, at) => activity.connectionDropped(id, name, line, at),
      back: (itemId, at) => activity.connectionBack(itemId, at),
    },
    settings: avaStore,
    log: log.child({ part: 'connection-health' }),
    now,
  });
  const fixConnection = async (fix: ConnectionFix): Promise<void> => {
    switch (fix) {
      case 'allow_calendar': {
        // macOS asks only once: after that, its Calendars pane is where he allows it again
        if ((await calendar.status()).access === 'not_determined') await calendar.request();
        else await run('/usr/bin/open', [CALENDAR_PRIVACY_PANE], { env: hostToolEnv(), timeoutMs: 15_000 });
        return;
      }
      case 'open_ollama':
        return openApp('ollama');
      case 'open_lmstudio':
        return openApp('lmstudio');
      case 'start_docker':
        await sandbox.startDocker();
        return;
      case 'restart_whatsapp': {
        // Only a line he linked that dropped: restarting one never linked would start linking, his second click
        if (whatsapp.status().state !== 'disconnected') fail('invalid', 'Restart WhatsApp under WhatsApp below.');
        await whatsapp.restart();
        return;
      }
    }
  };
  server.add(
    ...connectionsRoutes({
      store: connectionsStore,
      vaults,
      calendar,
      whatsapp,
      brain: { version: config.version, startedAt },
      now,
      health: connectionHealth,
      fix: fixConnection,
    }),
  );
  // WhatsApp settings in the app (docs/desktop-parity.md): number, test, folders, guests, groups
  server.add(
    ...whatsappViewRoutes({
      whatsapp,
      workspaces: () => (workspacesStore.mirror()?.mirror.workspaces ?? []).map(({ id, name }) => ({ id, name })),
    }),
  );
  // Workspaces, product profile and growth in the app (docs/desktop-port.md §3, wave 2)
  server.add(...workspacesRoutes({ store: workspacesStore, now }));
  // Workflows and Skills in the app (docs/desktop-port.md §3): the extension's, mirrored here on its paired tick
  server.add(
    ...workflowsViewRoutes({
      workflows: workflowsStore(avaStore.database),
      skills: skillsMirror,
      now,
    }),
  );
  // Adding a skill from the app: pasted, linked or his files, checked before he saves it (docs/skills.md)
  server.add(...skillsRoutes({ service: skillsService }));
  // Voice in the app (docs/desktop-voice.md, V2): local speech models, fetched only from the pinned catalog on his click
  const listenModels = new ListenModels({
    dir: join(config.dataDir, 'voice-models'),
    fetch: (deps.fetch as typeof fetch | undefined) ?? globalThis.fetch,
  });
  server.add(
    ...voiceRoutes({
      models: listenModels,
      transcriber: new Transcriber({ models: listenModels }),
      speech: new Speech({ models: listenModels, trace: line => voiceTrace.record(line) }),
      turn: new TurnDetector({ models: listenModels }),
      live: new LiveTokens({
        model: () => assistant.model(),
        key: () => assistant.modelKey(),
        fetch: (deps.fetch as typeof fetch | undefined) ?? globalThis.fetch,
      }),
    }),
  );
  server.add(...desktopAgentRoutes({ agents: new DesktopAgents(now, brainAgentsSource(agentRunner, agentStore)) }));
  server.add(...keysRoutes({ desk: keysDesk, home: deps.home ?? homedir(), runner: run, now }));
  server.add(
    ...brainRoutes({
      config,
      server,
      pairing,
      sandbox,
      gh,
      mcp,
      artifacts,
      studio,
      workflows,
      meet,
      openApp,
      whatsapp,
      registry,
      approvals: new ApprovalLedger(now),
      engine,
      startedAt,
      now,
    }),
  );

  return {
    config,
    server,
    pairing,
    sandbox,
    mcp,
    artifacts,
    studio,
    workflows,
    meet,
    whatsapp,
    registry,
    engine,
    backups,
    backupSecrets,
    vaults,
    calendar,
    desktop,
    desktopToken: desktopToken.token,
    keysToken: keysToken.token,
    internalSecret,
    async start(): Promise<number> {
      const port = await server.listen();
      await workflows.start();
      agentRunner.start();
      jobs.start();
      // Tests read no one's real Documents folder: only one they give
      if (deps.home !== undefined || !process.env.VITEST) void knowledgeSources.start();
      if (deps.home !== undefined || !process.env.VITEST) twinService.start();
      if (!process.env.VITEST) {
        modelWatch.start();
        connectionHealth.start();
        learnTimer = setInterval(() => void learner.tick(), LEARN_TICK_MS);
        learnTimer.unref?.();
        expireTasks();
        expiryTimer = setInterval(expireTasks, 60 * 60_000);
        expiryTimer.unref?.();
        diagnoseTimer = setInterval(() => void selfDiagnosis.tick(), DIAGNOSE_EVERY_MS);
        diagnoseTimer.unref?.();
      }
      await whatsapp.init();
      // Slow starters do not hold up the API: health says what is still starting
      void mcp.start().catch(error => {
        log.warn('MCP servers did not start', { error: (error as Error).message });
        diagnostics.note('start_failed', 'MCP servers');
      });
      void connectorHub.start().catch(error => {
        log.warn('Connectors did not start', { error: (error as Error).message });
        diagnostics.note('start_failed', 'Connectors');
      });
      void engine?.start().catch(error => {
        log.warn('The agent engine did not start', { error: (error as Error).message });
        diagnostics.note('start_failed', 'The agent engine');
      });
      log.info('Ava Brain listening', { url: server.selfOrigin });
      return port;
    },
    async stop(): Promise<void> {
      workflows.stop();
      knowledgeSources.stop();
      twinService.stop();
      if (learnTimer) clearInterval(learnTimer);
      if (expiryTimer) clearInterval(expiryTimer);
      if (diagnoseTimer) clearInterval(diagnoseTimer);
      modelWatch.stop();
      connectionHealth.stop();
      await whatsapp.stop();
      await meet.shutdown().catch(error => log.warn('Ava did not leave cleanly', { error: (error as Error).message }));
      await engine?.stop();
      await mcp.stop();
      await connectorHub.stop();
      await server.close();
      // After the server: no sync or click can start a run on a closed database
      await agentRunner.stop();
      await jobs.stop();
      avaStore.close();
    },
  };
}
