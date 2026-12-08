import { randomBytes } from 'node:crypto';
import { auth, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { BRAIN_CONNECTORS_MAX, MIRROR_TOOLS_MAX } from '@protocol';
import type {
  AvaConnector,
  BrainConnector,
  BrainConnectorChange,
  MirrorTool,
  ToolCallReply,
  ToolDescriptor,
} from '@protocol';
import { isPrivateHost } from '@engine/net';
import { connectorUrlProblem } from '../connections/routes';
import { systemResolver } from '../workflows/publicFetch';
import type { Resolver } from '../workflows/publicFetch';
import { AppError, fail, toAppError } from '../errors';
import type { Logger } from '../log';
import { fingerprintOf, pickAnnotations, toContent } from '../mcp/manager';
import type { ToolLike } from '../mcp/manager';
import type { ConnectorSecret, ConnectorSecrets } from './secrets';
import type { BrainConnectorsStore, ConnectorRow } from './store';

/**
 * Ava's own connectors (docs/desktop-app.md §7.12): remote MCP servers Ava Brain connects to itself, so Ava on the Mac
 * uses them with Chrome closed. He adds them in the app; each tool is off until he chooses, and a tool that changed
 * is off again until he looks. Signing in opens the service's own page in his browser, and only on his click: a
 * sign-in that runs out while Ava works says "Needs sign-in" and opens nothing.
 */

const START_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 60_000;
// A sign-in not finished within this time is forgotten
export const PENDING_SIGN_IN_MS = 15 * 60_000;
const PENDING_MAX = 20;
// What one tool's answer may put in front of the model
const ANSWER_CHARS = 12_000;

export interface ConnectorClient {
  listTools(): Promise<ToolLike[]>;
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Omit<ToolCallReply, 'ok'>>;
  close(): Promise<void>;
}

export type ConnectorConnect = (
  url: URL,
  options: { authProvider?: OAuthClientProvider; token?: string; fetch?: FetchLike },
) => Promise<ConnectorClient>;

export type ConnectorAuth = (
  provider: OAuthClientProvider,
  options: { serverUrl: string | URL; authorizationCode?: string; fetchFn?: FetchLike },
) => Promise<'AUTHORIZED' | 'REDIRECT'>;

/** The SDK's Streamable HTTP client for one connector. */
export const sdkConnectorConnect: ConnectorConnect = async (url, { authProvider, token, fetch }) => {
  const transport = new StreamableHTTPClientTransport(url, {
    authProvider,
    fetch,
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  const client = new Client({ name: 'ava-brain', version: '1' }, { capabilities: {} });
  await client.connect(transport, { timeout: START_TIMEOUT_MS });
  return {
    async listTools() {
      const tools: ToolLike[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: CALL_TIMEOUT_MS });
        tools.push(...(page.tools as ToolLike[]));
        cursor = page.nextCursor;
      } while (cursor && tools.length < MIRROR_TOOLS_MAX);
      return tools;
    },
    async callTool(name, args, signal) {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS, signal });
      return { isError: Boolean(result.isError), content: toContent(result.content) };
    },
    close: () => client.close(),
  };
};

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * Fetch for a connector and its sign-in. The connector's own address is the one he typed; any other address a server
 * names (its sign-in server, its registration) must be https and public, so a server cannot point Ava Brain at this
 * Mac or the local network. Those other addresses follow no redirect.
 */
export function connectorFetch(own: URL, resolve: Resolver = systemResolver, send: typeof fetch = fetch): FetchLike {
  return async (input, init) => {
    const url = new URL(String(input));
    const isOwn = (target: URL) => target.host === own.host && target.protocol === own.protocol;
    if (isOwn(url)) {
      // Its own server may move it along its own address (a trailing slash), never elsewhere
      let target = url;
      for (let hop = 0; hop <= 3; hop++) {
        const response = await send(target, { ...init, redirect: 'manual' });
        const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
        if (!location) return response;
        target = new URL(location, target);
        if (!isOwn(target)) throw new AppError('forbidden', 'The connector sent Ava Brain to another address.');
      }
      throw new AppError('network', 'The connector redirected too many times.');
    }
    if (url.protocol !== 'https:') throw new AppError('forbidden', `${url.host} is not an https address.`);
    const private_ = () => new AppError('forbidden', `${url.hostname} is a private or local address.`);
    if (isPrivateHost(url.hostname)) throw private_();
    const addresses = await resolve(url.hostname).catch(() => []);
    if (!addresses.length) throw new AppError('network', `${url.hostname} could not be found.`);
    if (addresses.some(entry => isPrivateHost(entry.address))) throw private_();
    return send(url, { ...init, redirect: 'error' });
  };
}

/** A page Ava may open in his browser for a sign-in: https, or http on this Mac. */
export function safeSignInUrl(url: URL): boolean {
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/** A tool's answer as words for the model: text as it is, other blocks named, never more than ANSWER_CHARS. */
export function answerText(content: ToolCallReply['content']): string {
  const parts = content.map(block => {
    if (block.type === 'text') return block.text;
    if (block.type === 'image') return '[an image]';
    return block.text ?? `[${block.uri}]`;
  });
  const text = parts.join('\n').trim() || '(no answer)';
  return text.length > ANSWER_CHARS ? `${text.slice(0, ANSWER_CHARS)}…` : text;
}

interface LiveTool {
  name: string;
  title: string | null;
  description: string;
  readOnly: boolean;
  hash: string;
  inputSchema: Record<string, unknown>;
  annotations: ToolDescriptor['annotations'];
}

interface Live {
  status: BrainConnector['status'];
  error: string | null;
  client: ConnectorClient | null;
  tools: LiveTool[];
  generation: number;
}

/** A tool he allowed in Ava, as the assistant offers it. */
export interface OfferedTool {
  id: string;
  name: string;
  tool: string;
  description: string;
  policy: 'read' | 'approve';
  hash: string;
}

/** What the assistant needs of Ava's connectors. */
export interface ConnectorsForAva {
  offered(): OfferedTool[];
  call(
    id: string,
    tool: string,
    args: Record<string, unknown>,
    options: { signal: AbortSignal; hash: string; approved: boolean },
  ): Promise<{ isError: boolean; text: string }>;
}

export interface HubDeps {
  store: BrainConnectorsStore;
  secrets: ConnectorSecrets;
  log: Logger;
  // Where the service sends him back: http://127.0.0.1:<port>/v1/connectors/callback (known once the server listens)
  redirectUrl: () => string;
  // Opens a page in his default browser
  openUrl: (url: string) => Promise<void>;
  connect?: ConnectorConnect;
  auth?: ConnectorAuth;
  // Tests reach servers on this Mac; the default refuses private addresses other than the connector's own
  fetchFor?: (own: URL) => FetchLike;
  now?: () => number;
  newId?: () => string;
  // Things that fail quietly (#177): tools past the cap, which Ava never sees by name
  // A connector back under the cap, or removed, clears its line
  diagnostics?: {
    note(kind: 'tools_cut', name: string, detail: string): void;
    clear(kind: 'tools_cut', name: string): void;
  };
}

export class ConnectorHub implements ConnectorsForAva {
  private readonly live = new Map<string, Live>();
  private readonly pending = new Map<string, { id: string; at: number }>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private generation = 0;

  constructor(private readonly deps: HubDeps) {}

  private get now() {
    return this.deps.now ?? Date.now;
  }

  /** Connects every connector he turned on; one failing does not stop the others. */
  async start(): Promise<void> {
    await Promise.all(this.deps.store.list().map(row => this.connect(row.id)));
  }

  async stop(): Promise<void> {
    const clients = [...this.live.values()].map(entry => entry.client);
    this.live.clear();
    await Promise.all(clients.map(client => client?.close().catch(() => undefined)));
  }

  list(): BrainConnector[] {
    return this.deps.store.list().map(row => this.view(row));
  }

  /** His choice for a tool now (for whether a change widens access). */
  policyOf(id: string, tool: string): MirrorTool['policy'] | null {
    const found = this.view(this.need(id)).tools.find(item => item.tool === tool);
    return found ? found.policy : null;
  }

  private view(row: ConnectorRow): BrainConnector {
    const entry = this.live.get(row.id);
    const tools: MirrorTool[] = (entry?.tools ?? []).map(tool => {
      const choice = row.choices[tool.name];
      const same = choice?.hash === tool.hash;
      return {
        tool: tool.name,
        title: tool.title,
        description: tool.description.slice(0, 400),
        hash: tool.hash,
        state: !choice ? 'new' : same ? 'ok' : 'changed',
        policy: choice && same ? choice.policy : 'off',
        readOnly: tool.readOnly,
      };
    });
    // Tools he chose for that the server no longer offers (only once it answered)
    if (entry?.status === 'connected') {
      for (const [name, choice] of Object.entries(row.choices)) {
        if (tools.some(tool => tool.tool === name)) continue;
        tools.push({
          tool: name,
          title: null,
          description: '',
          hash: choice.hash,
          state: 'missing',
          policy: choice.policy,
          readOnly: false,
        });
      }
    }
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      host: new URL(row.url).host,
      authKind: row.authKind,
      enabled: row.enabled,
      status: row.enabled ? (entry?.status ?? 'connecting') : 'disabled',
      lastError: row.enabled ? (entry?.error ?? null) : null,
      secretSaved: Boolean(row.secret),
      tools: tools.slice(0, MIRROR_TOOLS_MAX),
    };
  }

  private need(id: string): ConnectorRow {
    const row = this.deps.store.get(id);
    if (!row) fail('not_found', 'Ava has no such connector any more.');
    return row;
  }

  /** His change from the app. Whether it needed his second click is the route's to check. */
  async change(change: BrainConnectorChange): Promise<void> {
    switch (change.kind) {
      case 'add': {
        const problem = connectorUrlProblem(change.url);
        if (problem) fail('invalid', problem);
        const rows = this.deps.store.list();
        if (rows.length >= BRAIN_CONNECTORS_MAX)
          fail('invalid', `Ava keeps at most ${BRAIN_CONNECTORS_MAX} connectors.`);
        const url = new URL(change.url);
        if (rows.some(row => sameServer(new URL(row.url), url))) fail('invalid', 'Ava has this server already.');
        const id = this.deps.newId?.() ?? `c${randomBytes(8).toString('hex')}`;
        this.deps.store.add({
          id,
          name: change.name,
          url: url.href,
          authKind: change.authKind,
          enabled: true,
          choices: {},
          secret: null,
          createdAt: this.now(),
        });
        void this.connect(id);
        return;
      }
      case 'enabled':
        this.need(change.id);
        this.deps.store.setEnabled(change.id, change.enabled);
        await this.connect(change.id);
        return;
      case 'remove': {
        this.need(change.id);
        const gone = this.deps.store.get(change.id);
        if (gone) this.deps.diagnostics?.clear('tools_cut', gone.name);
        this.forgetSignIns(change.id);
        this.deps.store.remove(change.id);
        await this.drop(change.id);
        return;
      }
      case 'tool-policy': {
        const row = this.need(change.id);
        const tool = this.live.get(change.id)?.tools.find(item => item.name === change.tool);
        if (!tool) fail('not_found', 'The server does not offer that tool now.');
        if (tool.hash !== change.hash) fail('invalid', 'That tool changed while you looked: look at it again.');
        this.deps.store.setChoices(change.id, {
          ...row.choices,
          [change.tool]: { hash: change.hash, policy: change.policy },
        });
        return;
      }
      case 'token': {
        const row = this.need(change.id);
        if (row.authKind !== 'token') fail('invalid', 'This connector does not use a token.');
        await this.updateSecret(change.id, secret => {
          secret.token = change.token;
        });
        await this.connect(change.id);
        return;
      }
      case 'sign-in':
        await this.signIn(change.id);
        return;
      case 'sign-out':
        this.need(change.id);
        this.forgetSignIns(change.id);
        // Through the lock: a token save already queued (a sign-in's code, a renewal) cannot sign him back in
        await this.updateSecret(change.id, secret => {
          delete secret.token;
          delete secret.oauth;
        });
        this.deps.store.setSecret(change.id, null);
        await this.connect(change.id);
        return;
      case 'reconnect':
        this.need(change.id);
        await this.connect(change.id);
        return;
    }
  }

  /** Forgets a connector's live entry at once (any connect still waiting sees it is not current), then closes it. */
  private async drop(id: string): Promise<void> {
    this.generation++;
    const client = this.live.get(id)?.client;
    this.live.delete(id);
    await client?.close().catch(() => undefined);
  }

  /** (Re)connects one connector and lists its tools. Never throws: the state says what happened. */
  async connect(id: string): Promise<void> {
    const generation = ++this.generation;
    const old = this.live.get(id)?.client;
    const row = this.deps.store.get(id);
    // This connect is the current one from here on; an older one still waiting writes nothing after this
    if (!row) this.live.delete(id);
    else {
      this.live.set(id, {
        status: row.enabled ? 'connecting' : 'disabled',
        error: null,
        client: null,
        tools: [],
        generation,
      });
    }
    await old?.close().catch(() => undefined);
    if (!row || !row.enabled) return;
    const current = () => this.live.get(id)?.generation === generation;
    const set = (
      status: Live['status'],
      error: string | null,
      client: ConnectorClient | null = null,
      tools: LiveTool[] = [],
    ) => {
      if (current()) this.live.set(id, { status, error, client, tools, generation });
    };
    let client: ConnectorClient | null = null;
    try {
      const secret = await this.deps.secrets.open(row.secret);
      if (row.authKind === 'token' && !secret.token) return void set('needs_auth', 'Paste its token.');
      if (row.authKind === 'oauth' && !secret.oauth?.tokens) return void set('needs_auth', 'Sign in with the service.');
      const url = new URL(row.url);
      client = await (this.deps.connect ?? sdkConnectorConnect)(url, {
        token: row.authKind === 'token' ? secret.token : undefined,
        authProvider: row.authKind === 'oauth' ? this.provider(row, false) : undefined,
        fetch: this.fetchFor(url),
      });
      const listed = await client.listTools();
      if (listed.length >= MIRROR_TOOLS_MAX) {
        this.deps.diagnostics?.note(
          'tools_cut',
          row.name,
          `Lists ${listed.length > MIRROR_TOOLS_MAX ? listed.length : `${MIRROR_TOOLS_MAX} or more`} tools; Ava sees the first ${MIRROR_TOOLS_MAX}`,
        );
      } else this.deps.diagnostics?.clear('tools_cut', row.name);
      const tools = listed.slice(0, MIRROR_TOOLS_MAX).map(tool => ({
        name: tool.name.slice(0, 128),
        title: pickAnnotations(tool.annotations ?? {})?.title ?? null,
        description: (tool.description ?? '').slice(0, 4000),
        readOnly: pickAnnotations(tool.annotations ?? {})?.readOnlyHint === true,
        hash: fingerprintOf(tool),
        inputSchema: tool.inputSchema ?? { type: 'object' },
        annotations: tool.annotations ? pickAnnotations(tool.annotations) : undefined,
      }));
      // A newer connect, a removal or a switch-off came while this one waited
      if (!current()) {
        await client.close().catch(() => undefined);
        return;
      }
      set('connected', null, client, tools);
      this.deps.log.info('connector ready', { connector: id, tools: tools.length });
    } catch (error) {
      await client?.close().catch(() => undefined);
      if (!current()) return;
      if (refusedSignIn(error)) {
        set(
          'needs_auth',
          row.authKind === 'none'
            ? 'This server asks for a sign-in: remove it and add it again with one.'
            : row.authKind === 'token'
              ? 'The service did not accept the token.'
              : 'Sign in with the service again.',
        );
      } else {
        set('error', toAppError(error).message.slice(0, 300));
      }
      this.deps.log.warn('connector did not connect', { connector: id });
    }
  }

  private fetchFor(own: URL): FetchLike {
    return this.deps.fetchFor ? this.deps.fetchFor(own) : connectorFetch(own);
  }

  // ── Signing in ───────────────────────────────────────────────────────────────────────────────────────────────────

  private waitingSignIn(id: string): boolean {
    for (const item of this.pending.values()) {
      if (item.id === id && this.now() - item.at <= PENDING_SIGN_IN_MS) return true;
    }
    return false;
  }

  private forgetSignIns(id: string): void {
    for (const [state, item] of this.pending) if (item.id === id) this.pending.delete(state);
  }

  private updateSecret(id: string, edit: (secret: ConnectorSecret) => void): Promise<void> {
    const run = async () => {
      const row = this.deps.store.get(id);
      if (!row) return;
      const secret = await this.deps.secrets.open(row.secret);
      edit(secret);
      this.deps.store.setSecret(id, await this.deps.secrets.seal(secret));
    };
    const next = (this.locks.get(id) ?? Promise.resolve()).then(run, run);
    this.locks.set(
      id,
      next.catch(() => undefined),
    );
    return next;
  }

  private async oauthOf(id: string): Promise<NonNullable<ConnectorSecret['oauth']>> {
    await this.locks.get(id);
    return (await this.deps.secrets.open(this.deps.store.get(id)?.secret ?? null)).oauth ?? {};
  }

  /**
   * The SDK's view of a connector's sign-in. Only an interactive one (his click on "Sign in") registers a waiting
   * sign-in and records the page to open; any other leaves an in-flight sign-in alone and opens nothing.
   */
  private provider(row: ConnectorRow, interactive: boolean): OAuthClientProvider & { opened(): URL | null } {
    let target: URL | null = null;
    const redirectUrl = this.deps.redirectUrl();
    const edit = (change: (oauth: NonNullable<ConnectorSecret['oauth']>) => void) =>
      this.updateSecret(row.id, secret => {
        secret.oauth ??= {};
        change(secret.oauth);
      });
    return {
      get redirectUrl() {
        return redirectUrl;
      },
      get clientMetadata() {
        return {
          client_name: 'Ava',
          redirect_uris: [redirectUrl],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        };
      },
      state: () => {
        const state = randomBytes(24).toString('base64url');
        if (interactive) {
          if (this.pending.size >= PENDING_MAX) this.pending.delete(this.pending.keys().next().value!);
          this.pending.set(state, { id: row.id, at: this.now() });
        }
        return state;
      },
      clientInformation: async () => {
        const client = (await this.oauthOf(row.id)).client as
          (OAuthClientInformationMixed & { redirect_uris?: string[] }) | undefined;
        // A client registered for another address (Ava Brain's port changed) registers again
        if (client?.redirect_uris && !client.redirect_uris.includes(redirectUrl)) return undefined;
        return client;
      },
      saveClientInformation: info =>
        // Without his click, a sign-in he started is left alone: its client stays the one it registered
        !interactive && this.waitingSignIn(row.id)
          ? undefined
          : edit(oauth => {
              oauth.client = { redirect_uris: [redirectUrl], ...info };
            }),
      tokens: async () => (await this.oauthOf(row.id)).tokens as OAuthTokens | undefined,
      saveTokens: tokens =>
        edit(oauth => {
          oauth.tokens = tokens;
          delete oauth.verifier;
        }),
      redirectToAuthorization: url => {
        if (interactive) target = url;
      },
      saveCodeVerifier: verifier => (interactive ? edit(oauth => void (oauth.verifier = verifier)) : undefined),
      codeVerifier: async () => {
        const verifier = (await this.oauthOf(row.id)).verifier;
        if (!verifier) throw new AppError('invalid', 'No sign-in is waiting.');
        return verifier;
      },
      invalidateCredentials: scope =>
        edit(oauth => {
          const keepSignIn = !interactive && this.waitingSignIn(row.id);
          if ((scope === 'all' || scope === 'client') && !keepSignIn) delete oauth.client;
          if (scope === 'all' || scope === 'tokens') delete oauth.tokens;
          if ((scope === 'all' || scope === 'verifier') && !keepSignIn) delete oauth.verifier;
        }),
      opened: () => target,
    };
  }

  /** His click on "Sign in": the service's own page opens in his browser. */
  async signIn(id: string): Promise<void> {
    const row = this.need(id);
    if (row.authKind !== 'oauth') fail('invalid', 'This connector does not sign in with the service.');
    this.forgetSignIns(id);
    const provider = this.provider(row, true);
    let result: 'AUTHORIZED' | 'REDIRECT';
    try {
      result = await (this.deps.auth ?? auth)(provider, {
        serverUrl: row.url,
        fetchFn: this.fetchFor(new URL(row.url)),
      });
    } catch (error) {
      fail('unavailable', `The service did not start a sign-in: ${toAppError(error).message}`.slice(0, 300));
    }
    if (result === 'AUTHORIZED') {
      await this.connect(id);
      return;
    }
    const target = provider.opened();
    if (!target || !safeSignInUrl(target)) fail('unavailable', 'The service gave no sign-in page Ava can open.');
    await this.deps.openUrl(target.href);
  }

  /** Where the service sent him back. Answers in words for the page he sees. */
  async finishSignIn(query: {
    state: string | null;
    code: string | null;
    error: string | null;
  }): Promise<{ ok: boolean; message: string }> {
    const waiting = query.state ? this.pending.get(query.state) : undefined;
    if (query.state) this.pending.delete(query.state);
    const row = waiting ? this.deps.store.get(waiting.id) : null;
    if (!waiting || !row || this.now() - waiting.at > PENDING_SIGN_IN_MS) {
      return {
        ok: false,
        message: 'Ava is not waiting for this sign-in, or it took too long. Start it again in Ava’s Connections.',
      };
    }
    if (query.error || !query.code) {
      return {
        ok: false,
        message: `The sign-in to ${row.name} was cancelled or refused. Try again in Ava’s Connections.`,
      };
    }
    try {
      const result = await (this.deps.auth ?? auth)(this.provider(row, false), {
        serverUrl: row.url,
        authorizationCode: query.code,
        fetchFn: this.fetchFor(new URL(row.url)),
      });
      if (result !== 'AUTHORIZED') throw new Error('not authorised');
    } catch {
      return { ok: false, message: `${row.name} did not accept the sign-in. Try again in Ava’s Connections.` };
    }
    void this.connect(row.id);
    return { ok: true, message: `Signed in to ${row.name}. You can close this tab and go back to Ava.` };
  }

  // ── For the assistant ────────────────────────────────────────────────────────────────────────────────────────────

  offered(): OfferedTool[] {
    return this.deps.store.list().flatMap(row => {
      const entry = this.live.get(row.id);
      if (!row.enabled || entry?.status !== 'connected') return [];
      return entry.tools.flatMap(tool => {
        const choice = row.choices[tool.name];
        if (!choice || choice.hash !== tool.hash || choice.policy === 'off') return [];
        return [
          {
            id: row.id,
            name: row.name,
            tool: tool.name,
            description: tool.description.slice(0, 300),
            policy: choice.policy,
            hash: tool.hash,
          },
        ];
      });
    });
  }

  /**
   * The paired extension's view (docs/desktop-app.md §7.13): every connector, with only the tools he allowed in the
   * app as they are now. Never an address or a secret.
   */
  forBrowser(): AvaConnector[] {
    return this.deps.store.list().map(row => {
      const view = this.view(row);
      const entry = this.live.get(row.id);
      const offered = new Map(
        this.offered()
          .filter(item => item.id === row.id)
          .map(item => [item.tool, item]),
      );
      return {
        id: row.id,
        name: row.name,
        status: view.status,
        lastError: view.lastError,
        tools: (entry?.tools ?? []).flatMap(tool => {
          const item = offered.get(tool.name);
          if (!item) return [];
          return [
            {
              name: tool.name,
              title: tool.title,
              description: tool.description,
              inputSchema: tool.inputSchema,
              ...(tool.annotations ? { annotations: tool.annotations } : {}),
              askFirst: item.policy === 'approve',
              hash: item.hash,
            },
          ];
        }),
      };
    });
  }

  /** A call from the paired extension: the tool as it is now, with his choice in the app checked again. */
  async callForBrowser(
    id: string,
    tool: string,
    args: Record<string, unknown>,
    options: { signal: AbortSignal; approved: boolean; hash?: string },
  ): Promise<{ isError: boolean; text: string }> {
    const item = this.offered().find(entry => entry.id === id && entry.tool === tool);
    if (!item) fail('forbidden', `"${tool}" is not allowed in the Ava app, or it is not connected there.`);
    // The extension approved the tool as listed then: one that changed since is looked at again first
    if (options.hash !== undefined && options.hash !== item.hash) {
      fail('forbidden', 'This tool changed in the Ava app; look at it again.');
    }
    if (item.policy === 'approve' && !options.approved) {
      fail('forbidden', `"${tool}" asks first in the Ava app: set it to Ask first in your browser too.`);
    }
    return this.call(id, tool, args, { signal: options.signal, hash: item.hash, approved: options.approved });
  }

  async call(
    id: string,
    tool: string,
    args: Record<string, unknown>,
    options: { signal: AbortSignal; hash: string; approved: boolean },
  ): Promise<{ isError: boolean; text: string }> {
    const row = this.need(id);
    if (!row.enabled) fail('forbidden', `${row.name} is turned off in Ava.`);
    let entry = this.live.get(id);
    if (!entry?.client) {
      await this.connect(id);
      entry = this.live.get(id);
    }
    if (!entry?.client || entry.status !== 'connected') {
      fail('unavailable', `${row.name} is not connected${entry?.error ? `: ${entry.error}` : '.'}`);
    }
    const live = entry.tools.find(item => item.name === tool);
    if (!live) fail('not_found', `${row.name} has no tool "${tool}" now.`);
    const choice = row.choices[tool];
    if (!choice || choice.hash !== live.hash || choice.policy === 'off') {
      fail('forbidden', `He has not allowed "${tool}" in Ava.`);
    }
    if (options.hash !== live.hash) fail('forbidden', `"${tool}" changed since he was asked; nothing was done.`);
    if (choice.policy === 'approve' && !options.approved) fail('forbidden', `"${tool}" asks him first.`);
    try {
      const result = await entry.client.callTool(tool, args, options.signal);
      return { isError: Boolean(result.isError), text: answerText(result.content) };
    } catch (error) {
      const appError = toAppError(error);
      // A call cut off may have done its work: never retried by itself (-32001 is the SDK's request timeout)
      const timedOut = (error as { code?: unknown } | null)?.code === -32001;
      if (timedOut || appError.kind === 'timeout' || appError.kind === 'network') {
        throw new AppError('unknown_outcome', `"${tool}" did not answer in time; it may or may not have run.`);
      }
      throw appError;
    }
  }
}

/** The service refused who we are: the SDK's UnauthorizedError, or an HTTP 401/403 from the transport. */
function refusedSignIn(error: unknown): boolean {
  if (error instanceof UnauthorizedError) return true;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 401 || code === 403) return true;
  return /\b401\b|unauthori[sz]ed/i.test((error as Error | null)?.message ?? '');
}

function sameServer(a: URL, b: URL): boolean {
  return a.origin === b.origin && a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '');
}
