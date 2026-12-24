import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import type { McpServerState, ToolCallReply, ToolDescriptor } from '@protocol';
import { AppError, fail, toAppError } from '../errors';
import type { Logger } from '../log';
import { mcpOwnFolder, sandboxedCommand, writeRefusedWhy } from './sandbox';
import type { McpSandboxOptions } from './sandbox';

/**
 * Local (stdio) MCP servers, configured on the Mac only, in `<data>/mcp.json`:
 *
 *   { "servers": { "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/notes"],
 *                             "env": {}, "readOnlyTools": ["read_file", "list_directory"] } } }
 *
 * Adding a server means running a program on this Mac, so only a person at the Mac can do it; the
 * extension can list and call tools but never add a server. Each server gets the default safe
 * environment plus its own `env`, never the companion's. Tools carry a fingerprint (name, description,
 * schema): a call must name the fingerprint and one that names an older one is refused, so a server that
 * changes a tool cannot reuse the user's earlier approval. Each server starts inside a file fence (mcp/sandbox.ts).
 */

export const mcpConfigSchema = z.object({
  servers: z
    .record(
      z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
      z.object({
        command: z.string().min(1).max(500),
        args: z.array(z.string().max(2000)).max(50).default([]),
        env: z.record(z.string(), z.string()).default({}),
        cwd: z.string().max(500).optional(),
        // Tools Avi may call without a click; everything else asks first
        readOnlyTools: z.array(z.string().max(200)).max(200).default([]),
        disabled: z.boolean().default(false),
        // Off only by his own edit of mcp.json: the server then runs without the file fence (mcp/sandbox.ts)
        sandbox: z.boolean().default(true),
        // Local service ports this server may reach although they run commands for a caller (mcp/sandbox.ts
        // COMMAND_PORTS), e.g. [5432] for a Postgres server; whole numbers only, so nothing else reaches the profile
        allowPorts: z.array(z.number().int().min(1).max(65535)).max(20).default([]),
        // Folders this server may change besides its own (mcp/sandbox.ts writeRefusedWhy says which are refused): full
        // paths only, no control characters
        allowWrite: z
          .array(
            z
              .string()
              .min(2)
              .max(500)
              .regex(/^\/[^\u0000-\u001f\u007f]*$/),
          )
          .max(20)
          .default([]),
      }),
    )
    .default({}),
});
export type McpConfig = z.infer<typeof mcpConfigSchema>;
export type McpServerConfig = McpConfig['servers'][string];

const CALL_TIMEOUT_MS = 60_000;
const START_TIMEOUT_MS = 20_000;

/** Stable JSON: keys sorted, so the same tool always hashes the same. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function fingerprintOf(tool: { name: string; description?: string; inputSchema?: unknown }): string {
  return createHash('sha256')
    .update(stable({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema ?? {} }))
    .digest('hex');
}

export interface ToolLike {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/** What the manager needs of an MCP client; the SDK's Client in use, a fake in tests. */
export interface McpConnection {
  listTools(): Promise<ToolLike[]>;
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Omit<ToolCallReply, 'ok'>>;
  close(): Promise<void>;
}

export type McpConnect = (name: string, config: McpServerConfig, fence?: McpSandboxOptions) => Promise<McpConnection>;

/** Turns what an MCP server returned into the protocol's content, keeping only known block kinds. */
export function toContent(raw: unknown): ToolCallReply['content'] {
  const blocks = (Array.isArray(raw) ? raw : []).filter(
    (block): block is Record<string, unknown> => Boolean(block) && typeof block === 'object' && !Array.isArray(block),
  );
  return blocks.flatMap((block): ToolCallReply['content'] => {
    if (block.type === 'text' && typeof block.text === 'string') return [{ type: 'text' as const, text: block.text }];
    if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
      return [{ type: 'image' as const, data: block.data, mimeType: block.mimeType }];
    }
    const resource = block.resource as { uri?: unknown; text?: unknown; mimeType?: unknown } | undefined;
    if (block.type === 'resource' && resource && typeof resource.uri === 'string') {
      return [
        {
          type: 'resource' as const,
          uri: resource.uri,
          text: typeof resource.text === 'string' ? resource.text : undefined,
          mimeType: typeof resource.mimeType === 'string' ? resource.mimeType : undefined,
        },
      ];
    }
    return [];
  });
}

// Where package managers keep their caches: each fenced server gets its own, in its own folder (#464)
const CACHE_ENV = {
  npm_config_cache: 'npm',
  XDG_CACHE_HOME: '',
  UV_CACHE_DIR: 'uv',
  UV_PYTHON_INSTALL_DIR: 'uv-python',
  PIP_CACHE_DIR: 'pip',
  BUN_INSTALL_CACHE_DIR: 'bun',
  YARN_CACHE_FOLDER: 'yarn',
} as const;

/**
 * How one server starts: inside the fence unless mcp.json turns it off. A fenced server may change only its own
 * folder (mcp.json `cwd` when writeRefusedWhy allows it, else mcpOwnFolder), temp and its allowWrite folders; it runs
 * there. Its package caches always live in `mcpOwnFolder/.cache` (also writable), unless its env says otherwise.
 */
export function launchFor(
  name: string,
  config: McpServerConfig,
  fence: McpSandboxOptions | undefined,
  options: { platform?: NodeJS.Platform; exists?: (path: string) => boolean } = {},
): { command: string; args: string[]; env: Record<string, string>; cwd: string; folders: string[] } {
  const plain = {
    command: config.command,
    args: [...config.args],
    env: { ...getDefaultEnvironment(), ...config.env },
    // Never the companion's own folder: his home unless mcp.json names a folder
    cwd: config.cwd ?? homedir(),
    folders: [] as string[],
  };
  if (!config.sandbox || !fence) return plain;
  const cwdAllowed = config.cwd !== undefined && writeRefusedWhy(config.cwd, fence) === null;
  const avaFolder = mcpOwnFolder(name, fence.home);
  const run = sandboxedCommand(config.command, config.args, {
    ...fence,
    allowPorts: config.allowPorts,
    serverFolder: avaFolder,
    ownFolder: cwdAllowed ? config.cwd : undefined,
    allowWrite: config.allowWrite,
    ...options,
  });
  if (!run.sandboxed) return plain;
  const caches = Object.fromEntries(
    Object.entries(CACHE_ENV).map(([key, sub]) => [key, join(avaFolder, '.cache', sub)]),
  );
  return {
    command: run.command,
    args: run.args,
    env: { ...getDefaultEnvironment(), ...caches, TMPDIR: join(avaFolder, '.tmp'), ...config.env },
    cwd: config.cwd ?? avaFolder,
    folders: [avaFolder, join(avaFolder, '.tmp')],
  };
}

/** The SDK's stdio client for one configured server, started inside the file fence unless mcp.json turns it off. */
export const sdkConnect: McpConnect = async (name, config, fence) => {
  const run = launchFor(name, config, fence);
  for (const folder of run.folders) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // Its own folder is a real folder, never a link to somewhere else
    if ([folder, dirname(folder)].some(path => !lstatSync(path).isDirectory())) {
      throw new AppError(
        'forbidden',
        `The folder of the MCP server "${name}" is not a plain folder, so it does not start.`,
      );
    }
  }
  const transport = new StdioClientTransport({
    command: run.command,
    args: run.args,
    env: run.env,
    cwd: run.cwd,
    stderr: 'ignore',
  });
  const client = new Client({ name: 'avi-brain', version: '1' }, { capabilities: {} });
  await client.connect(transport, { timeout: START_TIMEOUT_MS });
  return {
    async listTools() {
      const tools: ToolLike[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: CALL_TIMEOUT_MS });
        tools.push(...(page.tools as ToolLike[]));
        cursor = page.nextCursor;
      } while (cursor && tools.length < 1000);
      return tools;
    },
    async callTool(tool, args, signal) {
      const result = await client.callTool({ name: tool, arguments: args }, undefined, {
        timeout: CALL_TIMEOUT_MS,
        signal,
      });
      return {
        isError: Boolean(result.isError),
        content: toContent(result.content),
        ...(result.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
      };
    },
    close: () => client.close(),
  };
};

interface ServerEntry {
  config: McpServerConfig;
  state: McpServerState;
  connection: McpConnection | null;
  tools: ToolDescriptor[];
}

export class McpManager {
  private readonly servers = new Map<string, ServerEntry>();

  constructor(
    private readonly deps: {
      configPath: string;
      log: Logger;
      connect?: McpConnect;
      // The file fence each server starts in; by default Ava Brain's folder is the one holding mcp.json
      fence?: McpSandboxOptions;
    },
  ) {}

  /** Reads mcp.json and starts every enabled server; one failing server does not stop the others. */
  async start(): Promise<void> {
    let config: McpConfig = { servers: {} };
    try {
      config = mcpConfigSchema.parse(JSON.parse(await readFile(this.deps.configPath, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.deps.log.warn('mcp.json could not be read', { error: (error as Error).message });
      }
    }
    await Promise.all(Object.entries(config.servers).map(([name, server]) => this.startOne(name, server)));
  }

  private async startOne(name: string, config: McpServerConfig): Promise<void> {
    const entry: ServerEntry = {
      config,
      state: { name, state: config.disabled ? 'off' : 'starting', tools: 0, error: null },
      connection: null,
      tools: [],
    };
    this.servers.set(name, entry);
    if (config.disabled) return;
    try {
      if (!config.sandbox) this.deps.log.warn('mcp server runs without the file fence (mcp.json)', { server: name });
      const fence = this.deps.fence ?? { dataDir: dirname(this.deps.configPath) };
      if (config.sandbox) {
        for (const path of [...(config.cwd ? [config.cwd] : []), ...config.allowWrite]) {
          const why = writeRefusedWhy(path, fence);
          if (why) this.deps.log.warn('mcp.json folder not made writable', { server: name, why });
        }
      }
      entry.connection = await (this.deps.connect ?? sdkConnect)(name, config, fence);
      entry.tools = (await entry.connection.listTools()).map(tool => ({
        server: name,
        name: tool.name,
        description: (tool.description ?? '').slice(0, 4000),
        inputSchema: tool.inputSchema ?? { type: 'object' },
        ...(tool.annotations ? { annotations: pickAnnotations(tool.annotations) } : {}),
        fingerprint: fingerprintOf(tool),
      }));
      entry.state = { name, state: 'ready', tools: entry.tools.length, error: null };
      this.deps.log.info('mcp server ready', { server: name, tools: entry.tools.length });
    } catch (error) {
      entry.state = { name, state: 'error', tools: 0, error: toAppError(error).message.slice(0, 300) };
      this.deps.log.warn('mcp server failed to start', { server: name });
    }
  }

  states(): McpServerState[] {
    return [...this.servers.values()].map(entry => entry.state);
  }

  tools(): ToolDescriptor[] {
    return [...this.servers.values()].flatMap(entry => entry.tools);
  }

  /**
   * Whether a tool may run without a click: only when the user listed it as read-only in mcp.json. A
   * server's own readOnlyHint is its word about itself, so it is shown but never trusted.
   */
  isReadOnly(server: string, tool: string): boolean {
    const entry = this.servers.get(server);
    return Boolean(entry?.config.readOnlyTools.includes(tool));
  }

  async callTool(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    // fingerprint: the tool as he approved it; null only where each call already waits for his click on that very
    // call (agent sessions, which check the profile and the recorded approval first)
    options: { fingerprint: string | null; signal?: AbortSignal },
  ): Promise<ToolCallReply> {
    const entry = this.servers.get(server);
    if (!entry) fail('not_found', `There is no MCP server "${server}" on this Mac.`);
    if (!entry.connection || entry.state.state !== 'ready') {
      fail(
        'unavailable',
        `The MCP server "${server}" is not running${entry.state.error ? `: ${entry.state.error}` : '.'}`,
      );
    }
    const descriptor = entry.tools.find(item => item.name === tool);
    if (!descriptor) fail('not_found', `"${server}" has no tool "${tool}".`);
    if (options.fingerprint !== null && options.fingerprint !== descriptor.fingerprint) {
      fail('forbidden', `"${tool}" changed since you approved it. Review it again in Connectors.`);
    }
    try {
      return { ok: true, ...(await entry.connection.callTool(tool, args, options.signal)) };
    } catch (error) {
      const appError = toAppError(error);
      // A call cut off may have done its work: never retried by itself
      if (appError.kind === 'timeout' || appError.kind === 'network') {
        throw new AppError('unknown_outcome', `"${tool}" did not answer in time; it may or may not have run.`);
      }
      throw appError;
    }
  }

  async stop(): Promise<void> {
    await Promise.all([...this.servers.values()].map(entry => entry.connection?.close().catch(() => {})));
    this.servers.clear();
  }
}

export function pickAnnotations(raw: Record<string, unknown>): ToolDescriptor['annotations'] {
  const out: NonNullable<ToolDescriptor['annotations']> = {};
  if (typeof raw.title === 'string') out.title = raw.title.slice(0, 200);
  for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  return out;
}
