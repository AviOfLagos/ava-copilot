import type { z } from 'zod';
import { abortableSleep, AppError, CircuitBreaker, RETRY_POLICIES, toAppError, withRetry } from '@extension/shared';
import type { RetryPolicy } from '@extension/shared';
import { deleteSecret, getSecret, putSecret } from '@extension/storage';
import {
  artifactCreateReplySchema,
  artifactListReplySchema,
  artifactOpenReplySchema,
  BACKUP_ROUTES,
  RECORDING_ROUTES,
  recordingBeginReplySchema,
  recordingCommitReplySchema,
  CALENDAR_ROUTES,
  TRACES_ROUTES,
  DOCKER_ROUTES,
  DOCKER_START_TIMEOUT_MS,
  dockerStartReplySchema,
  calendarEventsReplySchema,
  calendarStatusReplySchema,
  OBSIDIAN_ROUTES,
  obsidianChooseReplySchema,
  obsidianNotesReplySchema,
  obsidianReadReplySchema,
  obsidianRemoveReplySchema,
  obsidianSearchReplySchema,
  obsidianVaultsReplySchema,
  obsidianWriteReplySchema,
  backupBeginReplySchema,
  backupCommitReplySchema,
  backupListReplySchema,
  backupPath,
  backupReadReplySchema,
  backupSecretsGetReplySchema,
  backupSecretsStateSchema,
  COMPANION_HOST,
  COMPANION_ROUTES,
  errorReplySchema,
  ghReplySchema,
  healthReplySchema,
  APP_ROUTES,
  MEET_ROUTES,
  meetSayReplySchema,
  meetStatusReplySchema,
  okReplySchema,
  pairReplySchema,
  sandboxRunReplySchema,
  sessionCreateReplySchema,
  sessionEventSchema,
  toolCallReplySchema,
  toolListReplySchema,
  AVA_CONNECTORS_ROUTES,
  avaConnectorsReplySchema,
  mailStopReplySchema,
  workflowRunReplySchema,
  workflowSyncReplySchema,
  WHATSAPP_ROUTES,
  DESKTOP_ROUTES,
  CAPABILITY_ROUTES,
  browserFrameReplySchema,
  browserPullReplySchema,
  browserDoneReplySchema,
  BRAIN_AGENT_ROUTES,
  MODELS_ROUTES,
  modelsPushReplySchema,
  modelsKeyReplySchema,
  CONNECTIONS_ROUTES,
  connectionsPushReplySchema,
  WORKSPACES_ROUTES,
  workspacesPushReplySchema,
  MIRROR_PUSH_ROUTES,
  workflowsPushReplySchema,
  skillsPushReplySchema,
  brainAgentsSyncReplySchema,
  BRAIN_DATA_ROUTES,
  SETTINGS_ROUTES,
  settingsSyncReplySchema,
  BRAIN_DATA_SYNC_ROUTES,
  BRAIN_MEETINGS_ROUTES,
  brainMeetingsChangesReplySchema,
  brainDataChangesReplySchema,
  brainDataEditsReplySchema,
  brainOwnKnowledgeReplySchema,
  brainDataImportReplySchema,
  desktopInboxReplySchema,
  desktopAgentsPushReplySchema,
  whatsappInboxReplySchema,
  whatsappMediaReplySchema,
  whatsappSendReplySchema,
  whatsappFilesReplySchema,
  whatsappFoldersReplySchema,
  whatsappSendFileReplySchema,
  whatsappStatusReplySchema,
  whatsappGuestsReplySchema,
  whatsappJoinCodesReplySchema,
  whatsappGuestInboxReplySchema,
  whatsappOutreachInboxReplySchema,
  whatsappOutreachReplySchema,
  whatsappGroupsReplySchema,
  whatsappGroupInboxReplySchema,
  whatsappGroupAdminReplySchema,
} from '@src/shared/lib/protocol/companion';
import type {
  BrowserProgressRequest,
  BrowserRequestSettled,
  AvaConnectorCallRequest,
  MailStopRequest,
  BrowserDoneRequest,
  BrainAgent,
  BrainDataChangesRequest,
  BrainMeetingsChangesRequest,
  BrainDataEditsRequest,
  BrainDataImportRequest,
  SettingsSyncRequest,
  WhatsAppGroupAdminRequest,
  WhatsAppGroupReplyRequest,
  WhatsAppGroupsRequest,
  WhatsAppGuestReplyRequest,
  WhatsAppGuestsRequest,
  WhatsAppOutreachRequest,
  WhatsAppJoinCodesRequest,
  ArtifactCreateRequest,
  DesktopReplyRequest,
  DesktopAgentResult,
  DesktopAgentsSnapshot,
  BackupBeginRequest,
  RecordingBeginRequest,
  GhRequest,
  HealthReply,
  SandboxRunRequest,
  SessionAnswerRequest,
  SessionCreateRequest,
  SessionEvent,
  SessionMessageRequest,
  ToolCallRequest,
  WorkflowPutRequest,
  WorkflowsPushRequest,
  SkillsPushRequest,
  MacApp,
  MeetJoinRequest,
  MeetSayRequest,
  ObsidianWriteRequest,
  WhatsAppQuietRequest,
  WhatsAppMediaRequest,
  WhatsAppPresenceRequest,
  WhatsAppReactRequest,
  WhatsAppReviseRequest,
  WhatsAppSendRequest,
  WhatsAppSendMediaRequest,
  WhatsAppFilesRequest,
  WhatsAppFoldersRequest,
  WhatsAppSendFileRequest,
  WhatsAppVoiceRequest,
  ModelsPushRequest,
  ModelsKeyRequest,
  ConnectionsPushRequest,
  WorkspacesPushRequest,
} from '@src/shared/lib/protocol/companion';
import {
  TWIN_API_ROUTES,
  twinGuidanceReplySchema,
  twinObserveReplySchema,
  twinRecordReplySchema,
  twinStatusReplySchema,
} from '@src/shared/lib/protocol/twin';
import type { TwinGuidanceRequest, TwinObserveRequest, TwinRecordRequest } from '@src/shared/lib/protocol/twin';
import { BRAIN_TOKEN_REF, brainSettingsStore } from './state';

/**
 * The extension's side of Ava Brain: one HTTP client over the shared protocol, in the background only
 * (it reads the token from the vault). Reads are retried with back-off (RETRY_POLICIES.companion); calls
 * that do something are sent once, with a request id, so a repeat by hand gets the first answer and never
 * runs twice. A breaker per address stops calling a companion that keeps failing, and remembers it in
 * session storage across worker restarts.
 */

export const NOT_RUNNING_MESSAGE = 'Ava Brain is not running on your Mac. Start it, then try again.';
const BREAKER_KEY = 'brain-breaker';
const DEFAULT_TIMEOUT_MS = 30_000;

export interface CompanionClientDeps {
  fetch: typeof fetch;
  port: () => Promise<number>;
  token: () => Promise<string | null>;
  breakerState: {
    load: () => Promise<ReturnType<CircuitBreaker['snapshot']> | undefined>;
    save: (snapshot: ReturnType<CircuitBreaker['snapshot']>) => Promise<void>;
  };
  retry?: Partial<RetryPolicy>;
}

interface CallOptions<S extends z.ZodType> {
  // No GET: the browser sends no Origin on an extension's GET, and the companion requires one
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  schema: S;
  body?: unknown;
  // Safe to repeat: retried on errors that may pass
  idempotent?: boolean;
  auth?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  // A check the user asked for goes through even while the breaker is open
  bypassBreaker?: boolean;
  retry?: Partial<RetryPolicy>;
}

const sessionStorage = () => (typeof chrome !== 'undefined' ? chrome.storage?.session : undefined);

const defaultDeps: CompanionClientDeps = {
  fetch: (input, init) => fetch(input, init),
  port: async () => (await brainSettingsStore.getSettings()).port,
  token: () => getSecret(BRAIN_TOKEN_REF),
  breakerState: {
    load: async () =>
      sessionStorage()
        ?.get(BREAKER_KEY)
        .then(items => items[BREAKER_KEY] as ReturnType<CircuitBreaker['snapshot']> | undefined)
        .catch(() => undefined),
    save: async snapshot => {
      await sessionStorage()
        ?.set({ [BREAKER_KEY]: snapshot })
        .catch(() => {});
    },
  },
};

export class CompanionClient {
  private breaker: CircuitBreaker | null = null;

  constructor(private readonly deps: CompanionClientDeps = defaultDeps) {}

  private async breakerFor(): Promise<CircuitBreaker> {
    if (!this.breaker) {
      const breaker = new CircuitBreaker();
      const saved = await this.deps.breakerState.load();
      if (saved) breaker.restore(saved);
      this.breaker = breaker;
    }
    return this.breaker;
  }

  async baseUrl(): Promise<string> {
    return `http://${COMPANION_HOST}:${await this.deps.port()}`;
  }

  private async call<S extends z.ZodType>(options: CallOptions<S>): Promise<z.infer<S>> {
    const base = await this.baseUrl();
    const headers: Record<string, string> = {};
    if (options.auth !== false) {
      const token = await this.deps.token();
      if (!token) throw new AppError('auth', 'Ava Brain is not paired with this browser yet.', { retryable: false });
      headers.Authorization = `Bearer ${token}`;
    }
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const breaker = await this.breakerFor();

    const once = async (): Promise<z.infer<S>> => {
      let response: Response;
      try {
        response = await this.deps.fetch(`${base}${options.path}`, {
          method: options.method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          credentials: 'omit',
          cache: 'no-store',
          // The companion never redirects; anything that does is not it
          redirect: 'error',
          signal: AbortSignal.any([
            ...(options.signal ? [options.signal] : []),
            AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
          ]),
        });
      } catch (error) {
        const appError = toAppError(error);
        if (appError.kind === 'network') throw new AppError('network', NOT_RUNNING_MESSAGE, { cause: error });
        throw appError;
      }
      const reply = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) {
        const parsed = errorReplySchema.safeParse(reply);
        const kind = parsed.success ? parsed.data.error.kind : response.status === 401 ? 'auth' : 'unavailable';
        const message = parsed.success ? parsed.data.error.message : `Ava Brain answered ${response.status}.`;
        throw new AppError(kind, message, {
          status: response.status,
          retryAfterMs: parsed.success ? parsed.data.error.retryAfterMs : undefined,
        });
      }
      const checked = options.schema.safeParse(reply);
      if (!checked.success) throw new AppError('invalid', 'Ava Brain sent an answer this version does not understand.');
      return checked.data;
    };

    const guarded = () => (options.bypassBreaker ? once() : breaker.call(once));
    try {
      return options.idempotent
        ? await withRetry(guarded, {
            ...RETRY_POLICIES.companion,
            ...this.deps.retry,
            ...options.retry,
            signal: options.signal,
          })
        : await guarded();
    } finally {
      await this.deps.breakerState.save(breaker.snapshot());
    }
  }

  // ── Pairing and health ──

  /** Trades a one-time code for a token, kept in the vault. */
  async pair(code: string, client = 'Ava Copilot'): Promise<z.infer<typeof pairReplySchema>> {
    const reply = await this.call({
      method: 'POST',
      path: COMPANION_ROUTES.pair,
      schema: pairReplySchema,
      body: { code, client },
      auth: false,
      bypassBreaker: true,
      timeoutMs: 10_000,
    });
    await putSecret(BRAIN_TOKEN_REF, reply.token);
    return reply;
  }

  /** Pairs with no code: Ava Brain accepts it from this extension's own origin unless the Mac turned it off. */
  async autoPair(client = 'Ava Copilot'): Promise<z.infer<typeof pairReplySchema>> {
    const reply = await this.call({
      method: 'POST',
      path: COMPANION_ROUTES.autoPair,
      schema: pairReplySchema,
      body: { client },
      auth: false,
      bypassBreaker: true,
      timeoutMs: 10_000,
    });
    await putSecret(BRAIN_TOKEN_REF, reply.token);
    return reply;
  }

  /** Tells the Mac to forget this browser (best effort) and forgets the token here. */
  async unpair(): Promise<void> {
    try {
      await this.call({
        method: 'POST',
        path: COMPANION_ROUTES.unpair,
        schema: okReplySchema,
        body: {},
        timeoutMs: 5000,
        bypassBreaker: true,
      });
    } catch {
      // Not running, or already forgotten: the token goes either way
    } finally {
      await deleteSecret(BRAIN_TOKEN_REF);
    }
  }

  health(options: { fresh?: boolean; signal?: AbortSignal; bypassBreaker?: boolean } = {}): Promise<HealthReply> {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.health,
      body: { fresh: Boolean(options.fresh) },
      schema: healthReplySchema,
      idempotent: true,
      retry: { attempts: 2 },
      timeoutMs: 8000,
      signal: options.signal,
      bypassBreaker: options.bypassBreaker,
    });
  }

  // ── Sandbox and gh (side effects: sent once) ──

  runSandbox(request: SandboxRunRequest, signal?: AbortSignal) {
    const seconds = request.policy?.timeoutSec ?? 300;
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.sandboxRun,
      schema: sandboxRunReplySchema,
      body: request,
      signal,
      timeoutMs: seconds * 1000 + 30_000,
    });
  }

  gh(request: GhRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.gh,
      schema: ghReplySchema,
      body: request,
      signal,
      timeoutMs: 90_000,
    });
  }

  // ── MCP tools ──

  listTools(signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.tools,
      body: {},
      schema: toolListReplySchema,
      idempotent: true,
      signal,
    });
  }

  // ── Ava's own connectors (docs/desktop-app.md §7.13) ──

  avaConnectors(signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: AVA_CONNECTORS_ROUTES.list,
      body: {},
      schema: avaConnectorsReplySchema,
      idempotent: true,
      signal,
    });
  }

  avaConnectorCall(request: AvaConnectorCallRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: AVA_CONNECTORS_ROUTES.call,
      schema: toolCallReplySchema,
      body: request,
      signal,
      timeoutMs: 90_000,
    });
  }

  mailStop(request: MailStopRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: AVA_CONNECTORS_ROUTES.mailStop,
      schema: mailStopReplySchema,
      body: request,
      idempotent: true,
      signal,
    });
  }

  callTool(request: ToolCallRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.toolCall,
      schema: toolCallReplySchema,
      body: request,
      signal,
      timeoutMs: 90_000,
    });
  }

  // ── Agent sessions ──

  createSession(request: SessionCreateRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.sessions,
      schema: sessionCreateReplySchema,
      body: request,
      signal,
      timeoutMs: 60_000,
    });
  }

  /** A follow-up; while the agent works, `turnPolicy` says whether it joins the task or waits its turn (#324). */
  sendMessage(sessionId: string, request: SessionMessageRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/${encodeURIComponent(sessionId)}/messages`,
      schema: okReplySchema,
      body: request,
      signal,
    });
  }

  answer(sessionId: string, request: SessionAnswerRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/${encodeURIComponent(sessionId)}/answer`,
      schema: okReplySchema,
      body: request,
      signal,
    });
  }

  /** Summarises the agent's older steps now; waits for a running task to end first (#327). */
  compactSession(sessionId: string, request: { requestId: string }, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/${encodeURIComponent(sessionId)}/compact`,
      schema: okReplySchema,
      body: request,
      signal,
    });
  }

  /** Starts the agent fresh in the same session: stops a running task, forgets the conversation, keeps the rest (#327). */
  clearSession(sessionId: string, request: { requestId: string }, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/${encodeURIComponent(sessionId)}/clear`,
      schema: okReplySchema,
      body: request,
      signal,
    });
  }

  cancelSession(sessionId: string, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: `${COMPANION_ROUTES.sessions}/${encodeURIComponent(sessionId)}/cancel`,
      schema: okReplySchema,
      body: {},
      idempotent: true,
      signal,
    });
  }

  /**
   * Follows a session's events from a cursor until `until` says stop, the session ends or the signal
   * aborts. A dropped connection is picked up again from the next index, with back-off, so no event is
   * missed or repeated. Returns the cursor to resume from.
   */
  async followSession(
    sessionId: string,
    options: {
      cursor?: number;
      signal: AbortSignal;
      onEvent: (event: SessionEvent) => void | Promise<void>;
      until?: (event: SessionEvent) => boolean;
    },
  ): Promise<number> {
    let cursor = options.cursor ?? 0;
    let done = false;
    const base = await this.baseUrl();
    while (!done && !options.signal.aborted) {
      await withRetry(
        async () => {
          const token = await this.deps.token();
          if (!token)
            throw new AppError('auth', 'Ava Brain is not paired with this browser yet.', { retryable: false });
          let response: Response;
          try {
            response = await this.deps.fetch(
              `${base}${COMPANION_ROUTES.sessions}/${encodeURIComponent(sessionId)}/events`,
              {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ cursor }),
                credentials: 'omit',
                cache: 'no-store',
                redirect: 'error',
                signal: options.signal,
              },
            );
          } catch (error) {
            const appError = toAppError(error);
            throw appError.kind === 'network'
              ? new AppError('network', NOT_RUNNING_MESSAGE, { cause: error })
              : appError;
          }
          if (!response.ok || !response.body) {
            const parsed = errorReplySchema.safeParse(await response.json().catch(() => null));
            throw new AppError(
              parsed.success ? parsed.data.error.kind : 'unavailable',
              parsed.success ? parsed.data.error.message : 'The session stream is not available.',
              {
                status: response.status,
              },
            );
          }
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { done: ended, value } = await reader.read();
            if (ended) break;
            buffer += decoder.decode(value, { stream: true });
            let newline;
            while ((newline = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, newline).trim();
              buffer = buffer.slice(newline + 1);
              if (!line) continue;
              const parsed = sessionEventSchema.safeParse(JSON.parse(line));
              // An error line, or something newer than this version knows: skipped
              if (!parsed.success) continue;
              cursor = parsed.data.index + 1;
              await options.onEvent(parsed.data);
              if (parsed.data.type === 'session.ended' || options.until?.(parsed.data)) {
                done = true;
                await reader.cancel().catch(() => {});
                return;
              }
            }
          }
        },
        { ...RETRY_POLICIES.companion, ...this.deps.retry, signal: options.signal },
      );
      // The companion ends a stream now and then; pick it up again after a breath
      if (!done) await abortableSleep(250, options.signal).catch(() => {});
    }
    return cursor;
  }

  // ── Routines on the Mac ──

  pushWorkflow(request: WorkflowPutRequest) {
    return this.call({
      method: 'PUT',
      path: `${COMPANION_ROUTES.workflows}/${encodeURIComponent(request.workflow.id)}`,
      schema: okReplySchema.loose(),
      body: request,
      // Putting the same routine twice leaves the same routine
      idempotent: true,
    });
  }

  deleteWorkflow(id: string) {
    return this.call({
      method: 'DELETE',
      path: `${COMPANION_ROUTES.workflows}/${encodeURIComponent(id)}`,
      schema: okReplySchema,
      idempotent: true,
    });
  }

  runWorkflow(id: string, requestId: string) {
    return this.call({
      method: 'POST',
      path: `${COMPANION_ROUTES.workflows}/${encodeURIComponent(id)}/run`,
      schema: workflowRunReplySchema,
      body: { requestId },
    });
  }

  answerWorkflowStep(request: { requestId: string; runId: string; nodeId: string; approved: boolean }) {
    return this.call({
      method: 'POST',
      path: `${COMPANION_ROUTES.workflows}/runs/answer`,
      schema: okReplySchema,
      body: request,
    });
  }

  syncWorkflows(cursor: number) {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.workflowSync,
      body: { cursor: Math.max(0, Math.floor(cursor)) },
      schema: workflowSyncReplySchema,
      idempotent: true,
    });
  }

  ackWorkflows(requestId: string, outboxIds: string[]) {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.workflowAck,
      schema: okReplySchema,
      body: { requestId, outboxIds },
      idempotent: true,
    });
  }

  // ── Traces ──

  /** Keeps a turn's trace on the Mac (telemetry/traces.ts); never trips the breaker other calls rely on. */
  keepTrace(trace: unknown) {
    return this.call({
      method: 'POST',
      path: TRACES_ROUTES.keep,
      schema: okReplySchema,
      body: { trace },
      bypassBreaker: true,
      timeoutMs: 10_000,
    });
  }

  // ── Artifacts ──

  listArtifacts(signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.artifactList,
      body: {},
      schema: artifactListReplySchema,
      idempotent: true,
      signal,
    });
  }

  createArtifact(request: ArtifactCreateRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: COMPANION_ROUTES.artifacts,
      schema: artifactCreateReplySchema,
      body: request,
      signal,
      timeoutMs: 15 * 60_000,
    });
  }

  /** The Avi Studio address for an artifact, with a one-time token in its fragment; only the companion's own. */
  async openArtifact(artifactId: string): Promise<string> {
    const reply = await this.call({
      method: 'POST',
      path: `${COMPANION_ROUTES.artifacts}/${encodeURIComponent(artifactId)}/open`,
      schema: artifactOpenReplySchema,
      body: {},
    });
    const url = new URL(reply.url);
    const base = new URL(await this.baseUrl());
    if (url.origin !== base.origin || !url.pathname.startsWith(`${COMPANION_ROUTES.studio}/`)) {
      throw new AppError('forbidden', 'Ava Brain gave an address that is not its own.');
    }
    return url.toString();
  }

  // ── Ava in a Google Meet call ──

  meetStatus(signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: MEET_ROUTES.status,
      body: {},
      schema: meetStatusReplySchema,
      idempotent: true,
      retry: { attempts: 2 },
      timeoutMs: 8000,
      signal,
    });
  }

  /** Opens Ava's browser at Google's sign-in page, for the user to sign in to her account by hand. */
  meetSignin() {
    return this.call({ method: 'POST', path: MEET_ROUTES.signin, body: {}, schema: meetStatusReplySchema });
  }

  /** Looks whether her browser is signed in (Ava Brain runs it for a few seconds) and which account it is. */
  meetCheck() {
    return this.call({
      method: 'POST',
      path: MEET_ROUTES.check,
      body: {},
      schema: meetStatusReplySchema,
      timeoutMs: 45_000,
    });
  }

  /** Opens a local model server's app on the Mac (Ollama, LM Studio); nothing else can be opened. */
  openApp(app: MacApp) {
    return this.call({
      method: 'POST',
      path: APP_ROUTES.open,
      body: { app },
      schema: okReplySchema,
      timeoutMs: 20_000,
    });
  }

  meetJoin(request: MeetJoinRequest) {
    return this.call({
      method: 'POST',
      path: MEET_ROUTES.join,
      body: request,
      schema: meetStatusReplySchema,
      timeoutMs: 60_000,
    });
  }

  /** Plays approved words into the call: a side effect, sent once. */
  meetSay(request: MeetSayRequest, signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: MEET_ROUTES.say,
      body: request,
      schema: meetSayReplySchema,
      timeoutMs: 45_000,
      signal,
    });
  }

  /** Stops her at once; goes through even while the breaker is open. */
  meetStop() {
    return this.call({
      method: 'POST',
      path: MEET_ROUTES.stop,
      body: {},
      schema: meetStatusReplySchema,
      idempotent: true,
      bypassBreaker: true,
      timeoutMs: 5000,
    });
  }

  meetLeave() {
    return this.call({
      method: 'POST',
      path: MEET_ROUTES.leave,
      body: {},
      schema: meetStatusReplySchema,
      idempotent: true,
      bypassBreaker: true,
      timeoutMs: 15_000,
    });
  }

  // ── Ava on WhatsApp (Ava Brain talks to the owner only) ──

  whatsappStatus(signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.status,
      body: {},
      schema: whatsappStatusReplySchema,
      idempotent: true,
      retry: { attempts: 2 },
      timeoutMs: 8000,
      signal,
    });
  }

  /** Starts linking (a code to scan) or restores the saved session. */
  whatsappLink() {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.link,
      body: {},
      schema: whatsappStatusReplySchema,
      timeoutMs: 30_000,
    });
  }

  whatsappConnect() {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.connect,
      body: {},
      schema: whatsappStatusReplySchema,
      timeoutMs: 15_000,
    });
  }

  whatsappRestart() {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.restart,
      body: {},
      schema: whatsappStatusReplySchema,
      timeoutMs: 60_000,
    });
  }

  whatsappUnlink() {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.unlink,
      body: {},
      schema: whatsappStatusReplySchema,
      idempotent: true,
      timeoutMs: 30_000,
    });
  }

  whatsappSetOwner(number: string | null) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.owner,
      body: { number },
      schema: whatsappStatusReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  /** Quiet hours, so Ava Brain holds to them too. */
  whatsappSetQuiet(request: WhatsAppQuietRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.quiet,
      body: request,
      schema: whatsappStatusReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  /** The owner's messages waiting: pulling also tells Ava Brain the browser is open. Not retried: the next poll is. */
  /** What the desktop app's window sent, taken (docs/desktop-app.md). */
  desktopInbox() {
    return this.call({
      method: 'POST',
      path: DESKTOP_ROUTES.inbox,
      body: {},
      schema: desktopInboxReplySchema,
      timeoutMs: 8000,
    });
  }

  /** The desktop messages kept here: Ava Brain forgets them. */
  desktopAck(ids: string[]) {
    return this.call({
      method: 'POST',
      path: DESKTOP_ROUTES.ack,
      body: { ids },
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  /** "Working", an answer, a wait for a click or an error, for the desktop app's window. */
  /** The agents, for the desktop app's Agents screen (#38); his clicks from the window come back. */
  desktopAgentsPush(snapshot: DesktopAgentsSnapshot) {
    return this.call({
      method: 'POST',
      path: DESKTOP_ROUTES.agentsPush,
      body: { snapshot },
      schema: desktopAgentsPushReplySchema,
      timeoutMs: 8000,
    });
  }

  /** How each of his clicks went. */
  desktopAgentsDone(results: DesktopAgentResult[]) {
    return this.call({
      method: 'POST',
      path: DESKTOP_ROUTES.agentsDone,
      body: { results },
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  desktopReply(request: DesktopReplyRequest) {
    return this.call({
      method: 'POST',
      path: DESKTOP_ROUTES.reply,
      body: request,
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  /** Page tasks Ava Brain's own loop hands to this browser (docs/desktop-app.md §7.3). Pulling marks it connected. */
  browserPull() {
    return this.call({
      method: 'POST',
      path: CAPABILITY_ROUTES.browserPull,
      // This version takes his clicks from the Ava app on a waiting request
      body: { answers: true },
      schema: browserPullReplySchema,
      timeoutMs: 8000,
    });
  }

  /** What became of a request a browser task waited on (the gate here owns it). */
  browserRequestSettled(request: BrowserRequestSettled) {
    return this.call({
      method: 'POST',
      path: CAPABILITY_ROUTES.browserRequestSettled,
      body: request,
      schema: okReplySchema,
      timeoutMs: 8000,
    });
  }

  /** One larger picture of a watched task's page (docs/agent-ui/spec.md §3.5). */
  browserFrame(request: { id: string; frame: string }) {
    return this.call({
      method: 'POST',
      path: CAPABILITY_ROUTES.browserFrame,
      body: request,
      schema: browserFrameReplySchema,
      timeoutMs: 4000,
    });
  }

  /** How the running page tasks go, for the Ava app's live card. */
  browserProgress(request: BrowserProgressRequest) {
    return this.call({
      method: 'POST',
      path: CAPABILITY_ROUTES.browserProgress,
      body: request,
      schema: okReplySchema,
      timeoutMs: 8000,
    });
  }

  /** The answer to one page task. */
  browserDone(request: BrowserDoneRequest) {
    return this.call({
      method: 'POST',
      path: CAPABILITY_ROUTES.browserDone,
      body: request,
      schema: browserDoneReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  /** The created agents, for Ava Brain to run their schedules (D7c); the ones it holds come back. */
  agentsSync(agents: BrainAgent[]) {
    return this.call({
      method: 'POST',
      path: BRAIN_AGENT_ROUTES.sync,
      body: { agents },
      schema: brainAgentsSyncReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  /** One part of his data, on his click (D7d). Safe to send again: a part sent twice writes the same rows. */
  dataImport(part: BrainDataImportRequest) {
    return this.call({
      method: 'POST',
      path: BRAIN_DATA_ROUTES.import,
      body: part,
      schema: brainDataImportReplySchema,
      idempotent: true,
      timeoutMs: 30_000,
    });
  }

  /**
   * The models picture for the app, his changes from it, and Ava's model there (desktop-port, models). Not retried
   * here: the next tick sends again.
   */
  modelsPush(request: ModelsPushRequest) {
    return this.call({
      method: 'POST',
      path: MODELS_ROUTES.push,
      body: request,
      schema: modelsPushReplySchema,
      timeoutMs: 8000,
    });
  }

  /** His "use the key from Chrome" in the app: one provider's key, only for that change. */
  modelsKey(request: ModelsKeyRequest) {
    return this.call({
      method: 'POST',
      path: MODELS_ROUTES.key,
      body: request,
      schema: modelsKeyReplySchema,
      timeoutMs: 8000,
    });
  }

  /** The connections picture for the app, and his changes from it (desktop-port, connections). Not retried here. */
  connectionsPush(request: ConnectionsPushRequest) {
    return this.call({
      method: 'POST',
      path: CONNECTIONS_ROUTES.push,
      body: request,
      schema: connectionsPushReplySchema,
      timeoutMs: 8000,
    });
  }

  /** The workspaces, products and numbers picture for the app, and his changes from it (desktop-port, wave 2). */
  workspacesPush(request: WorkspacesPushRequest) {
    return this.call({
      method: 'POST',
      path: WORKSPACES_ROUTES.push,
      body: request,
      schema: workspacesPushReplySchema,
      timeoutMs: 8000,
    });
  }

  /** The workflows picture for the app, and his changes from it (desktop-port, workflows). Not retried here. */
  workflowsViewPush(request: WorkflowsPushRequest) {
    return this.call({
      method: 'POST',
      path: MIRROR_PUSH_ROUTES.workflows,
      body: request,
      schema: workflowsPushReplySchema,
      timeoutMs: 8000,
    });
  }

  /** The skills picture for the app, and his changes from it (desktop-port, skills). Not retried here. */
  skillsViewPush(request: SkillsPushRequest) {
    return this.call({
      method: 'POST',
      path: MIRROR_PUSH_ROUTES.skills,
      body: request,
      schema: skillsPushReplySchema,
      timeoutMs: 8000,
    });
  }

  /** What changed in his data since the last tick, after his first import. Safe to send again: it writes the same rows. */
  dataChanges(change: BrainDataChangesRequest) {
    return this.call({
      method: 'POST',
      path: BRAIN_DATA_SYNC_ROUTES.changes,
      body: change,
      schema: brainDataChangesReplySchema,
      idempotent: true,
      timeoutMs: 30_000,
    });
  }

  /** His finished meetings that changed, for the Ava window (desktop-port, meetings). Safe to send again. */
  meetingsChanges(change: BrainMeetingsChangesRequest) {
    return this.call({
      method: 'POST',
      path: BRAIN_MEETINGS_ROUTES.changes,
      body: change,
      schema: brainMeetingsChangesReplySchema,
      idempotent: true,
      timeoutMs: 30_000,
    });
  }

  /** His edits from the Ava window, saying which of the last ones were applied. Safe to send again. */
  dataEdits(done: BrainDataEditsRequest['done']) {
    return this.call({
      method: 'POST',
      path: BRAIN_DATA_SYNC_ROUTES.edits,
      body: { done },
      schema: brainDataEditsReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  /** The files and links he added in the Ava app, and the words of the few asked for. Read-only. */
  ownKnowledge(keys: string[]) {
    return this.call({
      method: 'POST',
      path: BRAIN_DATA_SYNC_ROUTES.own,
      body: { keys },
      schema: brainOwnKnowledgeReplySchema,
      idempotent: true,
      timeoutMs: 30_000,
    });
  }

  /** The settings changed here, and the app's newer ones back (docs/desktop-port.md §1). Safe to send again. */
  settingsSync(request: SettingsSyncRequest) {
    return this.call({
      method: 'POST',
      path: SETTINGS_ROUTES.sync,
      body: request,
      schema: settingsSyncReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  whatsappInbox(signal?: AbortSignal) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.inbox,
      body: {},
      schema: whatsappInboxReplySchema,
      timeoutMs: 8000,
      signal,
    });
  }

  whatsappAck(ids: string[]) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.ack,
      body: { ids },
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  /** A queued message's voice note or photo (base64), or a document's text read on the Mac. */
  whatsappMedia(request: WhatsAppMediaRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.media,
      body: request,
      schema: whatsappMediaReplySchema,
      idempotent: true,
      // A document is read on the Mac first
      timeoutMs: 60_000,
    });
  }

  /** A message to the owner: a side effect, sent once with its request id. */
  whatsappSend(request: WhatsAppSendRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.send,
      body: request,
      schema: whatsappSendReplySchema,
      timeoutMs: 30_000,
    });
  }

  /** A voice note to the owner (Ogg/Opus, base64), sent once with its request id; the upload takes a moment. */
  whatsappVoice(request: WhatsAppVoiceRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.voice,
      body: request,
      schema: whatsappSendReplySchema,
      timeoutMs: 90_000,
    });
  }

  /** A picture, a short video or a file for him (#204); counted like any send. */
  whatsappSendMedia(request: WhatsAppSendMediaRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.sendMedia,
      body: request,
      schema: whatsappSendReplySchema,
      timeoutMs: 120_000,
    });
  }

  /** The folders of his Mac whose files Ava may send him (#204): listed, added or removed. */
  // ── Groups (#20) ──
  whatsappGroups(request: WhatsAppGroupsRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.groups,
      body: request,
      schema: whatsappGroupsReplySchema,
      idempotent: request.action === 'list',
      timeoutMs: 20_000,
    });
  }

  /** Joining, leaving and running a group: only from his click in the settings. */
  whatsappGroupAdmin(request: WhatsAppGroupAdminRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.groupAdmin,
      body: request,
      schema: whatsappGroupAdminReplySchema,
      timeoutMs: 30_000,
    });
  }

  whatsappGroupInbox() {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.groupInbox,
      body: {},
      schema: whatsappGroupInboxReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  whatsappGroupAck(ids: string[]) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.groupAck,
      body: { ids },
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  whatsappGroupReply(request: WhatsAppGroupReplyRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.groupReply,
      body: request,
      schema: whatsappStatusReplySchema,
      timeoutMs: 30_000,
    });
  }

  // ── Guests (#205) ──
  whatsappGuests(request: WhatsAppGuestsRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.guests,
      body: request,
      schema: whatsappGuestsReplySchema,
      idempotent: request.action === 'list',
      timeoutMs: 8000,
    });
  }

  whatsappJoinCodes(request: WhatsAppJoinCodesRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.joinCodes,
      body: request,
      schema: whatsappJoinCodesReplySchema,
      idempotent: request.action === 'list',
      timeoutMs: 8000,
    });
  }

  whatsappGuestInbox() {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.guestInbox,
      body: {},
      schema: whatsappGuestInboxReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  whatsappGuestAck(ids: string[]) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.guestAck,
      body: { ids },
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  whatsappGuestReply(request: WhatsAppGuestReplyRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.guestReply,
      body: request,
      schema: whatsappStatusReplySchema,
      timeoutMs: 30_000,
    });
  }

  // ── Messaging others on his say-so (#206) ──
  whatsappOutreach(request: WhatsAppOutreachRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.outreach,
      body: request,
      schema: whatsappOutreachReplySchema,
      idempotent: request.action === 'find',
      timeoutMs: request.action === 'find' ? 8000 : 30_000,
    });
  }

  whatsappOutreachInbox() {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.outreachInbox,
      body: {},
      schema: whatsappOutreachInboxReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  whatsappOutreachAck(ids: string[]) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.outreachAck,
      body: { ids },
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 8000,
    });
  }

  whatsappFolders(request: WhatsAppFoldersRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.folders,
      body: request,
      schema: whatsappFoldersReplySchema,
    });
  }

  /** Files in those folders whose names hold the words asked for, newest first: ids, never paths. */
  whatsappFiles(request: WhatsAppFilesRequest) {
    return this.call({ method: 'POST', path: WHATSAPP_ROUTES.files, body: request, schema: whatsappFilesReplySchema });
  }

  /** A found file to him; the first from a folder waits for his yes in the chat (`asked`). */
  whatsappSendFile(request: WhatsAppSendFileRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.sendFile,
      body: request,
      schema: whatsappSendFileReplySchema,
      timeoutMs: 120_000,
    });
  }

  /** "typing…" or "recording…" in his chat, or neither any more: nothing is sent, so it may repeat. */
  whatsappPresence(request: WhatsAppPresenceRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.presence,
      body: request,
      schema: whatsappSendReplySchema,
      idempotent: true,
      timeoutMs: 10_000,
    });
  }

  /** A reaction on one of his messages or hers. */
  whatsappReact(request: WhatsAppReactRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.react,
      body: request,
      schema: whatsappSendReplySchema,
      timeoutMs: 15_000,
    });
  }

  /** Her own last message edited or deleted, when he said so. */
  whatsappRevise(request: WhatsAppReviseRequest) {
    return this.call({
      method: 'POST',
      path: WHATSAPP_ROUTES.revise,
      body: request,
      schema: whatsappSendReplySchema,
      timeoutMs: 15_000,
    });
  }

  // ── The twin (src/background/twin, docs/twin) ──

  /** Whether the user has the twin on. Carries nothing of any chat. */
  twinStatus() {
    return this.call({
      method: 'POST',
      path: TWIN_API_ROUTES.status,
      body: {},
      schema: twinStatusReplySchema,
      timeoutMs: 3000,
    });
  }

  /** Hands the twin a chat Ava read on a page the user has open. Kept only while the twin is on. */
  twinObserve(request: TwinObserveRequest) {
    return this.call({
      method: 'POST',
      path: TWIN_API_ROUTES.observe,
      body: request,
      schema: twinObserveReplySchema,
      timeoutMs: 8000,
    });
  }

  /** How the user writes to the person in a chat, for the agent's own prompt. */
  twinGuidance(request: TwinGuidanceRequest) {
    return this.call({
      method: 'POST',
      path: TWIN_API_ROUTES.guidance,
      body: request,
      schema: twinGuidanceReplySchema,
      timeoutMs: 3000,
    });
  }

  /** What became of a reply the agent drafted (sent as it was, edited, dropped). */
  twinRecord(request: TwinRecordRequest) {
    return this.call({
      method: 'POST',
      path: TWIN_API_ROUTES.feedback,
      body: request,
      schema: twinRecordReplySchema,
      timeoutMs: 8000,
    });
  }

  // ── Backups (src/background/backup) ──

  /** Whether Ava Brain answers on its port at all, paired or not: an answer without a token is a 401. */
  async reachable(): Promise<boolean> {
    try {
      await this.call({
        method: 'POST',
        path: COMPANION_ROUTES.health,
        body: { fresh: false },
        schema: healthReplySchema,
        auth: false,
        bypassBreaker: true,
        timeoutMs: 4000,
      });
      return true;
    } catch (error) {
      const kind = toAppError(error).kind;
      return kind !== 'network' && kind !== 'timeout';
    }
  }

  backupList() {
    return this.call({
      method: 'POST',
      path: BACKUP_ROUTES.list,
      body: {},
      schema: backupListReplySchema,
      idempotent: true,
      bypassBreaker: true,
      timeoutMs: 15_000,
    });
  }

  // ── Screen recordings saved on the Mac (docs/pm-desk.md, Part 7) ──

  /** Ava Brain answers a recording it already saved with its path, so a retried save makes no second file. */
  recordingBegin(request: RecordingBeginRequest) {
    return this.call({
      method: 'POST',
      path: RECORDING_ROUTES.begin,
      body: request,
      schema: recordingBeginReplySchema,
      idempotent: true,
      timeoutMs: 15_000,
    });
  }

  /** Ava Brain accepts the last part again, so a part whose answer was lost may be sent twice. */
  recordingChunk(uploadId: string, index: number, data: string) {
    return this.call({
      method: 'PUT',
      path: backupPath(RECORDING_ROUTES.chunk, { uploadId, index }),
      body: { data },
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 60_000,
    });
  }

  recordingCommit(uploadId: string) {
    return this.call({
      method: 'POST',
      path: backupPath(RECORDING_ROUTES.commit, { uploadId }),
      body: {},
      schema: recordingCommitReplySchema,
      timeoutMs: 60_000,
    });
  }

  backupBegin(request: BackupBeginRequest) {
    return this.call({
      method: 'POST',
      path: BACKUP_ROUTES.begin,
      body: request,
      schema: backupBeginReplySchema,
      idempotent: true,
      timeoutMs: 15_000,
    });
  }

  /** Ava Brain accepts the last part again, so a part whose answer was lost may be sent twice. */
  backupChunk(uploadId: string, index: number, data: string) {
    return this.call({
      method: 'PUT',
      path: backupPath(BACKUP_ROUTES.chunk, { uploadId, index }),
      body: { data },
      schema: okReplySchema,
      idempotent: true,
      timeoutMs: 60_000,
    });
  }

  backupCommit(uploadId: string) {
    return this.call({
      method: 'POST',
      path: backupPath(BACKUP_ROUTES.commit, { uploadId }),
      body: {},
      schema: backupCommitReplySchema,
      timeoutMs: 60_000,
    });
  }

  backupRead(id: string, index: number) {
    return this.call({
      method: 'POST',
      path: backupPath(BACKUP_ROUTES.read, { id }),
      body: { index },
      schema: backupReadReplySchema,
      idempotent: true,
      bypassBreaker: true,
      timeoutMs: 60_000,
    });
  }

  backupRemove(id: string) {
    return this.call({
      method: 'DELETE',
      path: backupPath(BACKUP_ROUTES.remove, { id }),
      schema: okReplySchema,
      timeoutMs: 15_000,
    });
  }

  backupSecretsPut(requestId: string, secrets: Record<string, string>) {
    return this.call({
      method: 'POST',
      path: BACKUP_ROUTES.secretsPut,
      body: { requestId, secrets },
      schema: backupSecretsStateSchema.extend({ ok: okReplySchema.shape.ok }),
      timeoutMs: 30_000,
    });
  }

  backupSecretsGet() {
    return this.call({
      method: 'POST',
      path: BACKUP_ROUTES.secretsGet,
      body: {},
      schema: backupSecretsGetReplySchema,
      idempotent: true,
      bypassBreaker: true,
      timeoutMs: 30_000,
    });
  }

  backupSecretsClear() {
    return this.call({
      method: 'DELETE',
      path: BACKUP_ROUTES.secretsClear,
      schema: okReplySchema,
      timeoutMs: 15_000,
    });
  }

  // ── Obsidian vault on the Mac (src/background/obsidian) ──

  obsidianVaults() {
    return this.call({
      method: 'POST',
      path: OBSIDIAN_ROUTES.vaults,
      body: {},
      schema: obsidianVaultsReplySchema,
      idempotent: true,
      bypassBreaker: true,
      timeoutMs: 15_000,
    });
  }

  /** With `expectVaultId`, Ava Brain chooses the folder only if it is still that vault. */
  obsidianChoose(requestId: string, path: string, expectVaultId?: string) {
    return this.call({
      method: 'POST',
      path: OBSIDIAN_ROUTES.choose,
      body: { requestId, path, ...(expectVaultId ? { expectVaultId } : {}) },
      schema: obsidianChooseReplySchema,
      idempotent: true,
      bypassBreaker: true,
      timeoutMs: 15_000,
    });
  }

  obsidianForget() {
    return this.call({
      method: 'POST',
      path: OBSIDIAN_ROUTES.forget,
      body: {},
      schema: okReplySchema,
      timeoutMs: 15_000,
    });
  }

  obsidianNotes(vaultId: string, options: { since?: number; cursor?: string | null; limit?: number } = {}) {
    return this.call({
      method: 'POST',
      path: OBSIDIAN_ROUTES.notes,
      body: { vaultId, since: options.since ?? 0, cursor: options.cursor ?? null, limit: options.limit ?? 1000 },
      schema: obsidianNotesReplySchema,
      idempotent: true,
      timeoutMs: 60_000,
    });
  }

  obsidianRead(vaultId: string, paths: string[]) {
    return this.call({
      method: 'POST',
      path: OBSIDIAN_ROUTES.read,
      body: { vaultId, paths },
      schema: obsidianReadReplySchema,
      idempotent: true,
      timeoutMs: 60_000,
    });
  }

  /** A write carries a request id, so a repeat after a lost answer gets the first answer and never writes twice. */
  obsidianWrite(request: ObsidianWriteRequest) {
    return this.call({
      method: 'POST',
      path: OBSIDIAN_ROUTES.write,
      body: request,
      schema: obsidianWriteReplySchema,
      idempotent: true,
      timeoutMs: 30_000,
    });
  }

  obsidianRemove(request: { requestId: string; vaultId: string; path: string }) {
    return this.call({
      method: 'POST',
      path: OBSIDIAN_ROUTES.remove,
      body: request,
      schema: obsidianRemoveReplySchema,
      idempotent: true,
      timeoutMs: 30_000,
    });
  }

  obsidianSearch(vaultId: string, query: string, limit = 20) {
    return this.call({
      method: 'POST',
      path: OBSIDIAN_ROUTES.search,
      body: { vaultId, query, limit },
      schema: obsidianSearchReplySchema,
      idempotent: true,
      timeoutMs: 60_000,
    });
  }

  // ── The Mac's Calendar (src/background/calendar) ──

  calendarStatus(options: { bypassBreaker?: boolean } = {}) {
    return this.call({
      method: 'POST',
      path: CALENDAR_ROUTES.status,
      body: {},
      schema: calendarStatusReplySchema,
      idempotent: true,
      bypassBreaker: options.bypassBreaker,
      timeoutMs: 40_000,
    });
  }

  /** Starts the Mac's Docker (Colima, Docker Desktop or OrbStack); answers once it is up or gave up. */
  dockerStart() {
    return this.call({
      method: 'POST',
      path: DOCKER_ROUTES.start,
      body: {},
      schema: dockerStartReplySchema,
      bypassBreaker: true,
      timeoutMs: DOCKER_START_TIMEOUT_MS + 10_000,
    });
  }

  /** Shows macOS's Calendars prompt on the Mac; waits for the user's answer. */
  calendarRequestAccess() {
    return this.call({
      method: 'POST',
      path: CALENDAR_ROUTES.request,
      body: {},
      schema: calendarStatusReplySchema,
      bypassBreaker: true,
      timeoutMs: 130_000,
    });
  }

  calendarEvents(from: number, to: number, calendarIds: string[] | null) {
    return this.call({
      method: 'POST',
      path: CALENDAR_ROUTES.events,
      body: { from: Math.floor(from), to: Math.floor(to), calendarIds },
      schema: calendarEventsReplySchema,
      idempotent: true,
      timeoutMs: 40_000,
    });
  }
}

export const companionClient = new CompanionClient();
