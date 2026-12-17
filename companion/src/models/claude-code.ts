import { spawn } from 'node:child_process';
import { accessSync, constants, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { CLAUDE_CODE_INSTALL_LINE, CLAUDE_CODE_SIGN_IN_LINE } from '@protocol';
import type { ClaudeCodeModelName, ClaudeCodeState } from '@protocol';

/**
 * Avi's own Claude Code plan as a model (his personal use on his own Mac only). Ava runs the official `claude` CLI he
 * installed and signed in to himself, in print mode, and reads its answer. She never reads, copies, keeps or forwards
 * Claude's sign-in: the CLI uses it on its own, from its own Keychain entry. Ava has no Claude login of her own.
 *
 * Claude Code's own tools are off (`--tools ""`, no MCP servers, no settings, hooks or skills from his files), and a
 * run that reports any tool anyway is stopped before it answers. So in these chats Ava answers in words only: none of
 * her tools (browser, WhatsApp, files, memory) and none of Claude Code's. See docs/claude-code-model.md.
 */

export const CLAUDE_CODE_PROVIDER = 'claude-code';
export const CLAUDE_CODE_MODELS: ClaudeCodeModelName[] = ['sonnet', 'opus'];

// The exact lines Avi may need, shown in Settings
export const INSTALL_LINE = CLAUDE_CODE_INSTALL_LINE;
export const SIGN_IN_LINE = CLAUDE_CODE_SIGN_IN_LINE;

export const LIMIT_MESSAGE = 'Your Claude Code plan has reached its usage limit.';

// Where a Mac's `claude` usually is, besides PATH (the app starts Ava Brain with a short PATH)
const KNOWN_DIRS = (home: string) => [
  join(home, '.local', 'bin'),
  join(home, '.claude', 'local'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];

const STATUS_TTL_MS = 60_000;
const CHECK_MS = 15_000;
// One answer's output is read up to this much; a runaway stream is cut off
const OUTPUT_MAX = 8 * 1024 * 1024;

// Read only to tell a limit or a sign-out from another failure; never shown or kept (they may name an account)
const LIMIT_RX = /usage limit|limit reached|hit your (usage )?limit|out of (extra )?usage|rate[ _-]?limit/i;
const AUTH_RX =
  /not logged in|please (run )?\/?login|log ?in again|invalid api key|authenticat|oauth token|credentials/i;

export interface ClaudeCodeStatus {
  state: ClaudeCodeState;
  version: string | null;
  // The plan's name as the CLI says it (pro, max…); never the account
  plan: string | null;
  checkedAt: number;
}

export interface ClaudeCodeUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export type ClaudeCodeEvent = { type: 'text'; text: string } | { type: 'done'; usage: ClaudeCodeUsage };

/** A failure of one run, by kind; its message is Ava's own sentence, never the CLI's words. */
export class ClaudeCodeError extends Error {
  constructor(
    readonly kind: 'limit' | 'signed-out' | 'missing' | 'tools-on' | 'failed' | 'stopped',
    message: string,
    // For a limit: when the CLI says it resets (ms), if it said
    readonly resetsAt: number | null = null,
  ) {
    super(message);
    this.name = 'ClaudeCodeError';
  }
}

export interface ClaudeCodeRun {
  model: ClaudeCodeModelName;
  system: string;
  prompt: string;
  signal?: AbortSignal;
}

export interface ClaudeCodeOptions {
  // The CLI to run; found on PATH and the usual places when absent (tests give a fake)
  bin?: string;
  // An empty folder the CLI runs in, so it finds no project files
  workDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

/** Runs the `claude` CLI on this Mac: its status, and one answer at a time per call. */
export class ClaudeCodeCli {
  private cached: ClaudeCodeStatus | null = null;
  private checking: Promise<ClaudeCodeStatus> | null = null;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;

  constructor(private readonly options: ClaudeCodeOptions = {}) {
    this.env = options.env ?? process.env;
    this.now = options.now ?? Date.now;
  }

  /** The CLI's path, or null when it is not installed. */
  find(): string | null {
    const executable = (path: string) => {
      try {
        accessSync(path, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    };
    if (this.options.bin) return executable(this.options.bin) ? this.options.bin : null;
    const home = this.env.HOME || homedir();
    const dirs = [...(this.env.PATH ?? '').split(delimiter).filter(Boolean), ...KNOWN_DIRS(home)];
    for (const dir of dirs) {
      const path = join(dir, 'claude');
      if (executable(path)) return path;
    }
    return null;
  }

  /** The status as last checked, when still fresh; checked again when not (or when `fresh`). */
  async status(fresh = false): Promise<ClaudeCodeStatus> {
    if (!fresh && this.cached && this.now() - this.cached.checkedAt < STATUS_TTL_MS) return this.cached;
    this.checking ??= this.check().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  /** The last status without checking (null: never checked). */
  lastStatus(): ClaudeCodeStatus | null {
    return this.cached;
  }

  private async check(): Promise<ClaudeCodeStatus> {
    const bin = this.find();
    const done = (state: ClaudeCodeState, version: string | null = null, plan: string | null = null) => {
      this.cached = { state, version, plan, checkedAt: this.now() };
      return this.cached;
    };
    if (!bin) return done('not-installed');
    const version = await this.exec(bin, ['--version']).catch(() => null);
    if (version === null) return done('not-installed');
    const shown = /\d+\.\d+\.\d+/.exec(version)?.[0] ?? null;
    const raw = await this.exec(bin, ['auth', 'status', '--json']).catch(() => '');
    // Only these three fields are read; the rest (his email, organisation) is never kept or passed on
    let parsed: { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown } = {};
    try {
      parsed = JSON.parse(raw.slice(raw.indexOf('{')));
    } catch {
      parsed = {};
    }
    if (parsed.loggedIn !== true) return done('signed-out', shown);
    const plan =
      typeof parsed.subscriptionType === 'string' && /^[a-z_]{2,20}$/i.test(parsed.subscriptionType)
        ? parsed.subscriptionType
        : null;
    // Signed in with an API key or a cloud provider, not a plan: answers would be billed to that, not his plan
    if (parsed.authMethod !== 'claude.ai') return done('not-plan', shown, null);
    return done('ready', shown, plan);
  }

  /** What the CLI gets of Ava Brain's environment: no keys, no tokens, nothing of hers. */
  childEnv(bin: string): NodeJS.ProcessEnv {
    const keep = ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'SHELL', 'CLAUDE_CONFIG_DIR'];
    const env: NodeJS.ProcessEnv = {};
    for (const name of keep) if (this.env[name]) env[name] = this.env[name];
    // The CLI's own folder and Node's, so a CLI installed with npm finds node; then the system's
    env.PATH = [dirname(bin), dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
    // No CLAUDE.md, auto memory or telemetry prompts in Ava's answers
    env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = '1';
    env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
    return env;
  }

  private workDir(): string {
    const dir = this.options.workDir ?? join(tmpdir(), 'ava-claude-code');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** A short command's output (status checks only). */
  private exec(bin: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: this.workDir(),
        env: this.childEnv(bin),
        stdio: ['ignore', 'pipe', 'ignore'],
        signal: AbortSignal.timeout(CHECK_MS),
      });
      let out = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (out.length < 64_000) out += chunk;
      });
      child.on('error', reject);
      child.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
    });
  }

  /** The arguments of one run: print mode, streamed JSON, every tool, MCP server and setting off. */
  static args(run: { model: ClaudeCodeModelName; systemFile: string }): string[] {
    return [
      '-p',
      '--model',
      run.model,
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      // No built-in tool at all (Bash, Edit, Read, Write, WebFetch…), and none by any other name
      '--tools',
      '',
      '--disallowedTools',
      'Bash',
      'Edit',
      'Write',
      'Read',
      'NotebookEdit',
      'WebFetch',
      'WebSearch',
      'Task',
      'Glob',
      'Grep',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--setting-sources',
      '',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-mode',
      'default',
      // From a file of Ava's own, not the command line: other programs on the Mac can read a command line
      '--system-prompt-file',
      run.systemFile,
    ];
  }

  /** One answer, streamed. Throws ClaudeCodeError; a limit says when it resets when the CLI said. */
  async *run(run: ClaudeCodeRun): AsyncGenerator<ClaudeCodeEvent> {
    if (!CLAUDE_CODE_MODELS.includes(run.model)) throw new ClaudeCodeError('failed', 'Unknown Claude Code model.');
    const bin = this.find();
    if (!bin) throw new ClaudeCodeError('missing', 'Claude Code is not installed on this Mac.');
    const work = this.workDir();
    const prompts = join(work, '.prompts');
    mkdirSync(prompts, { recursive: true, mode: 0o700 });
    const systemFile = join(prompts, `${randomUUID()}.txt`);
    writeFileSync(systemFile, run.system, { mode: 0o600 });
    const child = spawn(bin, ClaudeCodeCli.args({ model: run.model, systemFile }), {
      cwd: work,
      env: this.childEnv(bin),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stop = () => child.kill('SIGTERM');
    run.signal?.addEventListener('abort', stop, { once: true });
    const exited = new Promise<number | null>(resolve => child.on('close', code => resolve(code)));
    let spawnError: Error | null = null;
    child.on('error', error => {
      spawnError = error;
    });
    child.stdin.on('error', () => {
      // A CLI that exits before reading its prompt is reported by its exit, not by the pipe
    });
    child.stdin.end(run.prompt);
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 16_000) stderr += chunk;
    });

    let streamed = false;
    let limitAt: number | null = null;
    let limited = false;
    let result: { isError: boolean; text: string; usage: ClaudeCodeUsage } | null = null;
    let read = 0;
    let rest = '';
    child.stdout.setEncoding('utf8');
    try {
      for await (const chunk of child.stdout as AsyncIterable<string>) {
        read += chunk.length;
        if (read > OUTPUT_MAX) {
          stop();
          throw new ClaudeCodeError('failed', 'Claude Code sent more than Ava reads for one answer.');
        }
        rest += chunk;
        let at: number;
        while ((at = rest.indexOf('\n')) >= 0) {
          const line = rest.slice(0, at).trim();
          rest = rest.slice(at + 1);
          if (!line) continue;
          let event: Record<string, unknown>;
          try {
            event = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          const seen = readEvent(event);
          if (seen.kind === 'init' && !seen.toolless) {
            stop();
            throw new ClaudeCodeError(
              'tools-on',
              'Claude Code started with tools on, so Ava stopped it. Its tools must stay off.',
            );
          }
          if (seen.kind === 'text') {
            streamed = true;
            yield { type: 'text', text: seen.text };
          } else if (seen.kind === 'whole' && !streamed && seen.text) {
            streamed = true;
            yield { type: 'text', text: seen.text };
          } else if (seen.kind === 'limit') {
            limited = true;
            limitAt = seen.resetsAt;
          } else if (seen.kind === 'result') {
            result = seen;
          }
        }
      }
      const code = await exited;
      if (run.signal?.aborted) throw new ClaudeCodeError('stopped', 'Stopped.');
      if (spawnError) throw new ClaudeCodeError('missing', 'Claude Code could not be started on this Mac.');
      const said = `${result?.isError ? result.text : ''} ${stderr}`;
      if (limited && (!result || result.isError)) throw new ClaudeCodeError('limit', LIMIT_MESSAGE, limitAt);
      if (result?.isError || !result || code !== 0) {
        if (LIMIT_RX.test(said)) throw new ClaudeCodeError('limit', LIMIT_MESSAGE, limitAt);
        if (AUTH_RX.test(said))
          throw new ClaudeCodeError(
            'signed-out',
            `Claude Code is not signed in. Open Terminal, run ${SIGN_IN_LINE}, then try again.`,
          );
        throw new ClaudeCodeError('failed', 'Claude Code could not answer this time.');
      }
      if (!streamed && result.text) yield { type: 'text', text: result.text };
      yield { type: 'done', usage: result.usage };
    } finally {
      rmSync(systemFile, { force: true });
      run.signal?.removeEventListener('abort', stop);
      if (child.exitCode === null && child.signalCode === null) stop();
    }
  }
}

type Seen =
  | { kind: 'init'; toolless: boolean }
  | { kind: 'text'; text: string }
  | { kind: 'whole'; text: string }
  | { kind: 'limit'; resetsAt: number | null }
  | { kind: 'result'; isError: boolean; text: string; usage: ClaudeCodeUsage }
  | { kind: 'other' };

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** One line of the CLI's stream-json, as Ava reads it. */
export function readEvent(event: Record<string, unknown>): Seen {
  switch (event.type) {
    case 'system': {
      if (event.subtype !== 'init') return { kind: 'other' };
      const tools = event.tools;
      const mcp = event.mcp_servers;
      const empty = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0);
      return { kind: 'init', toolless: empty(tools) && empty(mcp) };
    }
    case 'stream_event': {
      const inner = event.event as { type?: string; delta?: { type?: string; text?: unknown } } | undefined;
      if (
        inner?.type === 'content_block_delta' &&
        inner.delta?.type === 'text_delta' &&
        typeof inner.delta.text === 'string'
      )
        return { kind: 'text', text: inner.delta.text };
      return { kind: 'other' };
    }
    case 'assistant': {
      const content = (event.message as { content?: unknown } | undefined)?.content;
      if (!Array.isArray(content)) return { kind: 'other' };
      const text = content
        .filter(
          (part): part is { type: 'text'; text: string } => part?.type === 'text' && typeof part.text === 'string',
        )
        .map(part => part.text)
        .join('');
      return { kind: 'whole', text };
    }
    case 'rate_limit_event': {
      const info = event.rate_limit_info as { status?: unknown; resetsAt?: unknown } | undefined;
      if (info?.status !== 'rejected') return { kind: 'other' };
      const resets = num(info.resetsAt);
      return { kind: 'limit', resetsAt: resets > 0 ? resets * 1000 : null };
    }
    case 'result': {
      const usage = (event.usage ?? {}) as Record<string, unknown>;
      return {
        kind: 'result',
        isError: event.is_error === true || (typeof event.subtype === 'string' && event.subtype !== 'success'),
        text: typeof event.result === 'string' ? event.result : '',
        usage: {
          inputTokens:
            num(usage.input_tokens) + num(usage.cache_read_input_tokens) + num(usage.cache_creation_input_tokens),
          outputTokens: num(usage.output_tokens),
        },
      };
    }
    default:
      return { kind: 'other' };
  }
}
