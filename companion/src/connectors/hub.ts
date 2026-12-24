import { randomBytes } from 'node:crypto';
import { auth, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  BRAIN_CONNECTOR_CALLS_MAX,
  BRAIN_CONNECTORS_MAX,
  BRAIN_ENV_NAME,
  BRAIN_HEADER_NAME,
  MIRROR_TOOLS_MAX,
} from '@protocol';
import type {
  AvaConnector,
  BrainConnector,
  BrainConnectorCall,
  BrainConnectorCommand,
  BrainConnectorTool,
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
import { fingerprintOf, pickAnnotations, sdkConnect, toContent } from '../mcp/manager';
import { sandboxedCommand } from '../mcp/sandbox';
import type { McpSandboxOptions } from '../mcp/sandbox';
import type { ToolLike } from '../mcp/manager';
import { qualify, uniqueSlug } from './names';
import { hideSecrets, secretValues } from './redact';
import { isMailConnector, sendsMail } from './mail-limits';
import type { MailAdmission, MailCaller, MailLimits, StopWhy } from './mail-limits';
import { riskOf } from './risk';
import type { Risk } from './risk';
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
  options: {
    authProvider?: OAuthClientProvider;
    token?: string;
    // A key in a header of his choosing ("header" auth)
    headers?: Record<string, string>;
    // A program on this Mac (stdio) instead of the address
    // name: the connector's own, for its own folder in the fence (mcp/sandbox.ts mcpOwnFolder)
    stdio?: { command: string; args: string[]; env: Record<string, string>; name?: string };
    fetch?: FetchLike;
    timeoutMs?: number;
  },
) => Promise<ConnectorClient>;

export type ConnectorAuth = (
  provider: OAuthClientProvider,
  options: { serverUrl: string | URL; authorizationCode?: string; fetchFn?: FetchLike },
) => Promise<'AUTHORIZED' | 'REDIRECT'>;

/** An SDK client as the hub uses it, with every request held to the time limit. */
function wrapClient(client: Client, timeoutMs: number): ConnectorClient {
  return {
    async listTools() {
      const tools: ToolLike[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: timeoutMs });
        tools.push(...(page.tools as ToolLike[]));
        cursor = page.nextCursor;
      } while (cursor && tools.length < MIRROR_TOOLS_MAX);
      return tools;
    },
    async callTool(name, args, signal) {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs, signal });
      return { isError: Boolean(result.isError), content: toContent(result.content) };
    },
    close: () => client.close(),
  };
}

/** A server that does not speak Streamable HTTP answers its first POST with 404 or 405: it may speak the older SSE. */
function olderServer(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return error instanceof StreamableHTTPError && (code === 404 || code === 405);
}

/**
 * The SDK's client for one connector: Streamable HTTP, then the older SSE for a server that only speaks that; or a
 * program on this Mac over stdio, inside the same file fence as mcp.json's servers (mcp/sandbox.ts).
 */
export function sdkConnectorConnectWith(fence?: McpSandboxOptions): ConnectorConnect {
  return async (url, { authProvider, token, headers, stdio, fetch, timeoutMs = CALL_TIMEOUT_MS }) => {
    if (stdio) {
      // Never a program outside the fence
      const fenced = fence ? sandboxedCommand(stdio.command, stdio.args, fence).sandboxed : false;
      if (!fence || !fenced)
        throw new AppError('unavailable', 'Ava Brain cannot fence programs here, so it runs none.');
      const connection = await sdkConnect(
        stdio.name ?? 'connector',
        {
          command: stdio.command,
          args: stdio.args,
          env: stdio.env,
          readOnlyTools: [],
          disabled: false,
          sandbox: true,
          allowPorts: [],
          allowWrite: [],
        },
        fence,
      );
      return connection;
    }
    const requestInit: RequestInit = {
      headers: { ...(headers ?? {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    };
    const open = async (transport: Transport) => {
      const client = new Client({ name: 'ava-brain', version: '1' }, { capabilities: {} });
      await client.connect(transport, { timeout: START_TIMEOUT_MS });
      return wrapClient(client, timeoutMs);
    };
    try {
      return await open(new StreamableHTTPClientTransport(url, { authProvider, fetch, requestInit }));
    } catch (error) {
      if (!olderServer(error)) throw error;
      return open(new SSEClientTransport(url, { authProvider, fetch, requestInit }));
    }
  };
}

/** The SDK's client with the default fence (tests and older callers). */
export const sdkConnectorConnect: ConnectorConnect = (url, options) => sdkConnectorConnectWith()(url, options);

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
  // What the service said about it, for risk.ts (only ever adds an ask)
  rawAnnotations: Record<string, unknown> | null;
  meta: Record<string, unknown> | null;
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
  // The name the model uses: `<slug>__<tool>`
  qualified: string;
  // The tool's inputs, as names (a trailing * when required)
  params: string[];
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
    options: { signal: AbortSignal; hash: string; approved: boolean; caller?: MailCaller },
  ): Promise<{ isError: boolean; text: string }>;
  // A call he said no to, for the connector's call log
  noteDenied?(id: string, tool: string): void;
  // An address no agent emails again (#79), when NexMail is connected
  stopMail?(address: string, why: StopWhy): string;
  hasMail?(): boolean;
  // Checks an agent's send before he is asked, and fills in `args` as it will go (throws when it may not)
  checkMail?(id: string, tool: string, args: Record<string, unknown>, caller: MailCaller): void;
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
  // An agent's email limits (#79): every NexMail send an agent makes passes them
  mail?: MailLimits;
  // The file fence a program on this Mac (stdio) runs in; without one no program runs
  fence?: McpSandboxOptions;
  // How long one request may take (tests shorten it)
  timeoutMs?: number;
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
  // Each connector's latest calls, newest first: kept in memory only, never inputs or answers
  private readonly calls = new Map<string, BrainConnectorCall[]>();
  // Each connector's secret values, to hide wherever a server echoes them
  private readonly hidden = new Map<string, string[]>();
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

  private riskOf(row: ConnectorRow, tool: LiveTool): Risk {
    return riskOf(
      { name: tool.name, title: tool.title, annotations: tool.rawAnnotations, meta: tool.meta },
      row.confirm.includes(tool.name),
    );
  }

  /** His choice as it applies: a tool that must ask is never run without asking, whatever was saved. */
  private policyFor(row: ConnectorRow, tool: LiveTool): MirrorTool['policy'] {
    const choice = row.choices[tool.name];
    if (!choice || choice.hash !== tool.hash) return 'off';
    return choice.policy === 'read' && this.riskOf(row, tool).destructive ? 'approve' : choice.policy;
  }

  private view(row: ConnectorRow): BrainConnector {
    const entry = this.live.get(row.id);
    const tools: BrainConnectorTool[] = (entry?.tools ?? []).map(tool => {
      const choice = row.choices[tool.name];
      const same = choice?.hash === tool.hash;
      const risk = this.riskOf(row, tool);
      return {
        tool: tool.name,
        title: tool.title,
        description: tool.description.slice(0, 400),
        hash: tool.hash,
        state: !choice ? 'new' : same ? 'ok' : 'changed',
        policy: this.policyFor(row, tool),
        readOnly: tool.readOnly,
        qualified: qualify(row.slug, tool.name),
        destructive: risk.destructive,
        why: risk.why,
        confirm: row.confirm.includes(tool.name),
        schema: schemaText(tool.inputSchema),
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
          qualified: qualify(row.slug, name),
          destructive: true,
          why: [],
          confirm: row.confirm.includes(name),
          schema: '',
        });
      }
    }
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      host: row.transport === 'stdio' ? 'this Mac' : new URL(row.url).host,
      authKind: row.authKind,
      enabled: row.enabled,
      status: row.enabled ? (entry?.status ?? 'connecting') : 'disabled',
      lastError: row.enabled ? (entry?.error ?? null) : null,
      secretSaved: Boolean(row.secret),
      tools: tools.slice(0, MIRROR_TOOLS_MAX),
      slug: row.slug,
      transport: row.transport,
      command: row.command,
      headerName: row.headerName,
      calls: this.calls.get(row.id) ?? [],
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
        const rows = this.deps.store.list();
        if (rows.length >= BRAIN_CONNECTORS_MAX)
          fail('invalid', `Ava keeps at most ${BRAIN_CONNECTORS_MAX} connectors.`);
        const stdio = change.transport === 'stdio';
        let url = '';
        let command: BrainConnectorCommand | null = null;
        if (stdio) {
          if (!change.command) fail('invalid', 'Give the program to run.');
          command = checkedCommand(change.command);
          if (change.authKind === 'oauth' || change.authKind === 'header') {
            fail('invalid', 'A program on this Mac takes its key in a variable: choose "A token I paste".');
          }
        } else {
          if (!change.url) fail('invalid', 'Give the server’s address.');
          const problem = connectorUrlProblem(change.url);
          if (problem) fail('invalid', problem);
          const parsed = new URL(change.url);
          if (rows.some(row => row.transport === 'http' && sameServer(new URL(row.url), parsed))) {
            fail('invalid', 'Ava has this server already.');
          }
          url = parsed.href;
        }
        const headerName = checkedHeaderName(change.authKind, stdio, change.headerName);
        const id = this.deps.newId?.() ?? `c${randomBytes(8).toString('hex')}`;
        this.deps.store.add({
          id,
          name: change.name,
          url,
          authKind: change.authKind,
          enabled: true,
          choices: {},
          secret: null,
          createdAt: this.now(),
          slug: uniqueSlug(
            change.name,
            rows.map(row => row.slug),
          ),
          transport: stdio ? 'stdio' : 'http',
          command,
          headerName,
          confirm: [],
        });
        void this.connect(id);
        return;
      }
      case 'edit': {
        const row = this.need(change.id);
        const fields: Parameters<BrainConnectorsStore['edit']>[1] = {};
        if (change.name !== undefined) {
          fields.name = change.name;
          // Its "tools left out" line is under its name: the next connect files it again under the new one
          if (change.name !== row.name) this.deps.diagnostics?.clear('tools_cut', row.name);
        }
        let moved = false;
        if (change.url !== undefined) {
          if (row.transport !== 'http') fail('invalid', 'This connector runs a program, not an address.');
          const problem = connectorUrlProblem(change.url);
          if (problem) fail('invalid', problem);
          const parsed = new URL(change.url);
          const others = this.deps.store.list().filter(other => other.id !== row.id && other.transport === 'http');
          if (others.some(other => sameServer(new URL(other.url), parsed)))
            fail('invalid', 'Ava has this server already.');
          moved = !sameServer(new URL(row.url), parsed);
          fields.url = parsed.href;
        }
        if (change.command !== undefined) {
          if (row.transport !== 'stdio') fail('invalid', 'This connector is an address, not a program.');
          fields.command = checkedCommand(change.command);
          moved = JSON.stringify(fields.command) !== JSON.stringify(row.command);
        }
        if (change.headerName !== undefined) {
          fields.headerName = checkedHeaderName(row.authKind, row.transport === 'stdio', change.headerName);
          // His key goes somewhere else now: he pastes it again
          if (fields.headerName !== row.headerName) moved = true;
        }
        if (moved) {
          // A key and choices given for one server never go to another. All in one step with the move, before any
          // wait: no connect in between reads the new place with the old key. A secret write still queued for the old
          // place finds the place changed and writes nothing (updateSecret).
          this.forgetSignIns(row.id);
          this.deps.store.setSecret(row.id, null);
          this.deps.store.setChoices(row.id, {});
          this.calls.delete(row.id);
          this.hidden.delete(row.id);
        }
        this.deps.store.edit(row.id, fields);
        if (moved) await this.drop(row.id);
        await this.connect(row.id);
        return;
      }
      case 'tool-confirm': {
        const row = this.need(change.id);
        const confirm = row.confirm.filter(name => name !== change.tool);
        if (change.confirm) confirm.push(change.tool);
        this.deps.store.setConfirm(row.id, confirm.slice(-500));
        // A tool he wants asked about stops running without asking at once, and stays so
        const choice = row.choices[change.tool];
        if (change.confirm && choice?.policy === 'read') {
          this.deps.store.setChoices(row.id, { ...row.choices, [change.tool]: { ...choice, policy: 'approve' } });
        }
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
        this.calls.delete(change.id);
        this.hidden.delete(change.id);
        await this.drop(change.id);
        return;
      }
      case 'tool-policy': {
        const row = this.need(change.id);
        const tool = this.live.get(change.id)?.tools.find(item => item.name === change.tool);
        if (!tool) fail('not_found', 'The server does not offer that tool now.');
        if (tool.hash !== change.hash) fail('invalid', 'That tool changed while you looked: look at it again.');
        if (change.policy === 'read' && this.riskOf(row, tool).destructive) {
          fail('invalid', 'This tool may send, change or delete things, so Ava always asks you before it runs.');
        }
        this.deps.store.setChoices(change.id, {
          ...row.choices,
          [change.tool]: { hash: change.hash, policy: change.policy },
        });
        return;
      }
      case 'token': {
        const row = this.need(change.id);
        if (row.authKind !== 'token' && row.authKind !== 'header')
          fail('invalid', 'This connector does not use a token.');
        await this.updateSecret(
          change.id,
          secret => {
            secret.token = change.token;
          },
          placeOf(row),
        );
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
      this.hidden.set(id, secretValues(secret));
      if ((row.authKind === 'token' || row.authKind === 'header') && !secret.token) {
        return void set('needs_auth', 'Paste its token.');
      }
      if (row.authKind === 'oauth' && !secret.oauth?.tokens) return void set('needs_auth', 'Sign in with the service.');
      const stdio = row.transport === 'stdio';
      if (stdio && !row.command) return void set('error', 'This connector has no program to run.');
      const url = stdio ? new URL('stdio://this-mac/') : new URL(row.url);
      const keyName = row.headerName ?? (stdio ? 'MCP_TOKEN' : null);
      client = await (this.deps.connect ?? sdkConnectorConnectWith(this.deps.fence))(url, {
        token: row.authKind === 'token' && !stdio ? secret.token : undefined,
        headers: row.authKind === 'header' && keyName && secret.token ? { [keyName]: secret.token } : undefined,
        stdio:
          stdio && row.command
            ? {
                command: row.command.command,
                args: row.command.args,
                env: row.authKind === 'token' && secret.token && keyName ? { [keyName]: secret.token } : {},
                name: `connector-${id}`,
              }
            : undefined,
        authProvider: row.authKind === 'oauth' && !stdio ? this.provider(row, false) : undefined,
        fetch: stdio ? undefined : this.fetchFor(url),
        timeoutMs: this.timeoutMs,
      });
      const listed = await client.listTools();
      if (listed.length >= MIRROR_TOOLS_MAX) {
        this.deps.diagnostics?.note(
          'tools_cut',
          row.name,
          `Lists ${listed.length > MIRROR_TOOLS_MAX ? listed.length : `${MIRROR_TOOLS_MAX} or more`} tools; Ava sees the first ${MIRROR_TOOLS_MAX}`,
        );
      } else this.deps.diagnostics?.clear('tools_cut', row.name);
      // A name is the service's word too: only plain names reach the model, the window or a log
      const tools = listed
        .filter(tool => TOOL_NAME.test(tool.name))
        .slice(0, MIRROR_TOOLS_MAX)
        .map(tool => ({
          name: tool.name,
          title: oneLine(pickAnnotations(tool.annotations ?? {})?.title ?? '') || null,
          description: (tool.description ?? '').slice(0, 4000),
          readOnly: pickAnnotations(tool.annotations ?? {})?.readOnlyHint === true,
          rawAnnotations: plainRecord(tool.annotations),
          meta: plainRecord(tool._meta),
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
        set('error', hideSecrets(toAppError(error).message, this.hidden.get(id) ?? []).slice(0, 300));
      }
      this.deps.log.warn('connector did not connect', { connector: id });
    }
  }

  private get timeoutMs(): number {
    return this.deps.timeoutMs ?? CALL_TIMEOUT_MS;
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

  /**
   * Changes a connector's sealed secret through its lock. `place` is where the change was meant for (a sign-in's
   * provider passes the place it was made for): when the connector has been pointed elsewhere since, nothing is written.
   */
  private updateSecret(id: string, edit: (secret: ConnectorSecret) => void, place?: string): Promise<void> {
    const run = async () => {
      const row = this.deps.store.get(id);
      if (!row) return;
      const before = placeOf(row);
      if (place !== undefined && place !== before) return;
      const secret = await this.deps.secrets.open(row.secret);
      edit(secret);
      const sealed = await this.deps.secrets.seal(secret);
      // Moved while this waited: the old place's key never lands on the new one
      const now = this.deps.store.get(id);
      if (!now || placeOf(now) !== before) return;
      this.deps.store.setSecret(id, sealed);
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
    // The place this sign-in is for: a token saved after he points the connector elsewhere is dropped
    const place = placeOf(row);
    const edit = (change: (oauth: NonNullable<ConnectorSecret['oauth']>) => void) =>
      this.updateSecret(
        row.id,
        secret => {
          secret.oauth ??= {};
          change(secret.oauth);
        },
        place,
      );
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
      tokens: async () => {
        const now = this.deps.store.get(row.id);
        // Never the tokens to a place other than the one this provider was made for
        if (!now || placeOf(now) !== place) return undefined;
        return (await this.oauthOf(row.id)).tokens as OAuthTokens | undefined;
      },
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
        const policy = this.policyFor(row, tool);
        if (policy === 'off') return [];
        return [
          {
            id: row.id,
            name: row.name,
            tool: tool.name,
            qualified: qualify(row.slug, tool.name),
            params: paramsOf(tool.inputSchema),
            description: tool.description.slice(0, 300),
            policy,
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
    options: { signal: AbortSignal; approved: boolean; hash?: string; caller?: MailCaller },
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
    return this.call(id, tool, args, {
      signal: options.signal,
      hash: item.hash,
      approved: options.approved,
      caller: options.caller,
    });
  }

  /** One line in a connector's call log: what ran and how it ended, never its inputs or answer. */
  private note(id: string, tool: string, outcome: BrainConnectorCall['outcome'], started: number, error?: string) {
    const list = this.calls.get(id) ?? [];
    list.unshift({
      at: started,
      tool: tool.slice(0, 128),
      outcome,
      ms: Math.max(0, this.now() - started),
      error: error ? hideSecrets(error, this.hidden.get(id) ?? []).slice(0, 300) : null,
    });
    this.calls.set(id, list.slice(0, BRAIN_CONNECTOR_CALLS_MAX));
  }

  hasMail(): boolean {
    return Boolean(this.deps.mail) && this.deps.store.list().some(row => row.enabled && isMailConnector(row));
  }

  checkMail(id: string, tool: string, args: Record<string, unknown>, caller: MailCaller): void {
    const row = this.deps.store.get(id);
    if (!row || !isMailConnector(row) || !sendsMail(tool)) return;
    if (!this.deps.mail) fail('unavailable', 'Email limits are not set up in Ava; an agent cannot send yet.');
    const schema = this.live.get(id)?.tools.find(item => item.name === tool)?.inputSchema;
    this.deps.mail!.admit(caller, tool, args, schema, { dry: true });
  }

  /** The browser's do-not-write list, added to Ava's own. */
  stopMailFromBrowser(stops: readonly { address: string; why: StopWhy; at: number }[]): number {
    if (!this.deps.mail) return 0;
    return this.deps.mail.stopAll(stops);
  }

  stopMail(address: string, why: StopWhy): string {
    if (!this.deps.mail) fail('unavailable', 'Email limits are not set up in Ava.');
    return this.deps.mail!.stop(address, why);
  }

  noteDenied(id: string, tool: string): void {
    if (this.deps.store.get(id)) this.note(id, tool, 'denied', this.now(), 'You said no.');
  }

  async call(
    id: string,
    tool: string,
    args: Record<string, unknown>,
    options: { signal: AbortSignal; hash: string; approved: boolean; caller?: MailCaller },
  ): Promise<{ isError: boolean; text: string }> {
    const started = this.now();
    const refuse = (kind: Parameters<typeof fail>[0], message: string): never => {
      if (this.deps.store.get(id)) this.note(id, tool, 'refused', started, message);
      fail(kind, message);
    };
    const row = this.need(id);
    if (!row.enabled) refuse('forbidden', `${row.name} is turned off in Ava.`);
    let entry = this.live.get(id);
    if (!entry?.client) {
      await this.connect(id);
      entry = this.live.get(id);
    }
    if (!entry?.client || entry.status !== 'connected') {
      refuse('unavailable', `${row.name} is not connected${entry?.error ? `: ${entry.error}` : '.'}`);
    }
    const live = entry!.tools.find(item => item.name === tool);
    if (!live) return refuse('not_found', `${row.name} has no tool "${tool}" now.`);
    const policy = this.policyFor(row, live);
    if (policy === 'off') refuse('forbidden', `He has not allowed "${tool}" in Ava.`);
    if (options.hash !== live.hash) refuse('forbidden', `"${tool}" changed since he was asked; nothing was done.`);
    if (policy === 'approve' && !options.approved) refuse('forbidden', `"${tool}" asks him first.`);
    // An agent's email (#79): checked last, so a send refused for another reason takes no place in the day
    let admitted: MailAdmission | null = null;
    const sent = { ...args };
    if (options.caller && isMailConnector(row) && sendsMail(tool)) {
      if (!this.deps.mail) refuse('unavailable', 'Email limits are not set up in Ava; an agent cannot send yet.');
      try {
        admitted = this.deps.mail!.admit(options.caller, tool, sent, live!.inputSchema);
      } catch (error) {
        const appError = toAppError(error);
        refuse(appError.kind, appError.message);
      }
    }
    const hide = (text: string) => hideSecrets(text, this.hidden.get(id) ?? []);
    // A hard stop on top of the SDK's own limit: a server that never answers cannot hold the turn
    const limit = AbortSignal.timeout(this.timeoutMs + 2_000);
    const signal = AbortSignal.any([options.signal, limit]);
    try {
      const result = await entry!.client!.callTool(tool, sent, signal);
      const text = hide(answerText(result.content));
      // NexMail said no: nothing went, so the new people get their places back
      if (result.isError) admitted?.release();
      else admitted?.went();
      this.note(id, tool, result.isError ? 'error' : 'ok', started, result.isError ? text.slice(0, 200) : undefined);
      return { isError: Boolean(result.isError), text };
    } catch (error) {
      const appError = toAppError(error);
      // A call cut off may have done its work: never retried by itself (-32001 is the SDK's request timeout)
      const timedOut =
        (error as { code?: unknown } | null)?.code === -32001 ||
        appError.kind === 'timeout' ||
        (limit.aborted && !options.signal.aborted);
      // Refused before anything happened: the places go back. Cut off, it may have gone, so they stay taken.
      if (['auth', 'forbidden', 'invalid', 'not_found', 'rate_limit', 'quota'].includes(appError.kind) && !timedOut) {
        admitted?.release();
      } else admitted?.went();
      if (timedOut || appError.kind === 'network') {
        const message = `"${tool}" did not answer in time; it may or may not have run.`;
        this.note(id, tool, 'timeout', started, message);
        throw new AppError('unknown_outcome', message);
      }
      const message = hide(appError.message).slice(0, 500);
      this.note(id, tool, 'error', started, message);
      throw new AppError(appError.kind, message);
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

// A tool name Ava passes on: letters, digits, `_`, `-` and `.`, as MCP names are
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const oneLine = (text: string) =>
  text
    .replace(/[\s"]+/g, ' ')
    .trim()
    .slice(0, 200);

/** Where a connector's key goes: its address or program, and the header or variable that carries the key. */
function placeOf(row: ConnectorRow): string {
  return JSON.stringify([row.transport, row.url, row.command, row.headerName]);
}

/** A JSON object as a plain record, or null. */
function plainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The input schema as the window shows it: indented JSON, cut to size. */
function schemaText(schema: Record<string, unknown>): string {
  let text: string;
  try {
    text = JSON.stringify(schema, null, 2);
  } catch {
    return '';
  }
  return text.length > 5_900 ? `${text.slice(0, 5_900)}\n…` : text;
}

/** A tool's inputs as names for the model's list, required ones marked: `to*`, `subject*`, `cc`. */
export function paramsOf(schema: Record<string, unknown>): string[] {
  const properties = plainRecord(schema.properties) ?? {};
  const required = new Set(
    Array.isArray(schema.required) ? schema.required.filter(item => typeof item === 'string') : [],
  );
  return Object.keys(properties)
    .filter(name => /^[A-Za-z0-9_.-]{1,64}$/.test(name))
    .slice(0, 20)
    .map(name => (required.has(name) ? `${name}*` : name));
}

// Names a program's key may not take: they change what the program loads or where it looks
const RESERVED_ENV =
  /^(PATH|HOME|USER|SHELL|TMPDIR|PWD|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|PERL5LIB|PERL5OPT|RUBYOPT|RUBYLIB|BASH_ENV|ENV|ZDOTDIR|DYLD_.*|LD_.*)$/;
// Headers the transport owns, or that would change who or what a request is
const RESERVED_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'accept',
  'connection',
  'transfer-encoding',
  'te',
  'upgrade',
  'cookie',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
  'origin',
  'referer',
  'proxy-authorization',
]);

/** Where the key goes: a header for "header" auth, a variable for a program with a token, else none. */
function checkedHeaderName(
  authKind: ConnectorRow['authKind'],
  stdio: boolean,
  name: string | undefined,
): string | null {
  const value = name?.trim() || null;
  if (stdio) {
    if (authKind !== 'token') return null;
    const env = value ?? 'MCP_TOKEN';
    if (!BRAIN_ENV_NAME.test(env) || RESERVED_ENV.test(env))
      fail('invalid', `${env} cannot hold the key: choose another name.`);
    return env;
  }
  if (authKind !== 'header') return null;
  if (!value) fail('invalid', 'Give the header the key goes in, e.g. X-API-Key.');
  if (!BRAIN_HEADER_NAME.test(value) || RESERVED_HEADERS.has(value.toLowerCase())) {
    fail('invalid', `${value} cannot carry the key: choose another header.`);
  }
  return value;
}

/** A program he gave: a name on the PATH (npx, uvx, node) or a full path, with plain arguments. */
function checkedCommand(given: { command: string; args?: string[] }): BrainConnectorCommand {
  const command = { command: given.command, args: given.args ?? [] };
  const program = command.command.trim();
  if (!/^(\/[^\0]+|[A-Za-z0-9][A-Za-z0-9._+-]*)$/.test(program)) {
    fail('invalid', 'Give the program as a name like npx, or as a full path.');
  }
  if (command.args.some(arg => arg.includes('\0'))) fail('invalid', 'An argument is not valid.');
  return { command: program, args: command.args };
}
