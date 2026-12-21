/**
 * `ava-brain keys install`: put the masker at ~/.ava-keys/mask and register the Ava Keys MCP server with the
 * coding agents on this Mac (v0: Claude Code). Idempotent; prints what it did, never a value.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ProcessRunner } from '../sandbox/process';
import { MASK_PROTOCOL } from './mask-core';
import { VAULT_BIN } from './run';

export const MCP_NAME = 'ava-keys';

export const maskPathOf = (home: string = homedir()) => join(home, '.ava-keys', 'mask');
export const maskSourceOf = (packageDir: string) => join(packageDir, 'dist', 'ava-keys-mask.mjs');

/**
 * A node path that survives upgrades: Homebrew's /opt/homebrew/bin/node when it is this node, since
 * process.execPath is the versioned Cellar path that disappears on the next `brew upgrade`.
 */
export function stableNode(
  execPath: string = process.execPath,
  candidates = ['/opt/homebrew/bin/node', '/usr/local/bin/node'],
): string {
  try {
    const real = realpathSync(execPath);
    for (const candidate of candidates) if (existsSync(candidate) && realpathSync(candidate) === real) return candidate;
  } catch {
    // fall through
  }
  return execPath;
}

/** The masker file: a `#!` line to this node, then the bundled masker. */
export function maskerContent(source: string, nodePath: string): string {
  return `#!${nodePath}\n${source.replace(/^#!.*\n/, '')}`;
}

export const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

/** Write the masker if it is missing or different; returns its hash. The folder is 0700, the file 0500. */
export function ensureMasker(opts: { packageDir: string; nodePath: string; home?: string }): {
  path: string;
  hash: string;
  wrote: boolean;
} {
  const path = maskPathOf(opts.home);
  const sourcePath = maskSourceOf(opts.packageDir);
  if (!existsSync(sourcePath))
    throw new Error(`${sourcePath} is missing: build Ava Brain first (npm run build in companion)`);
  const content = maskerContent(readFileSync(sourcePath, 'utf8'), opts.nodePath);
  const hash = sha256(content);
  if (existsSync(path) && sha256(readFileSync(path)) === hash) return { path, hash, wrote: false };
  const dir = join(path, '..');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  if (existsSync(path)) chmodSync(path, 0o700);
  writeFileSync(path, content, { mode: 0o500 });
  chmodSync(path, 0o500);
  return { path, hash, wrote: true };
}

/**
 * The root-owned masker (#60): installed by Avi's own `sudo` (scripts/ava-keys-harden.sh, also in dist/), next to offboard and run by
 * offboard's root-owned node, so nothing running as Avi can change what runs under an approved prompt. When it is there
 * it is the only masker used; ~/.ava-keys/mask is the fallback for a Mac where it is not installed yet.
 */
export const ROOT_MASKER = '/usr/local/libexec/ava-keys/mask';
export const OFFBOARD_NODE = '/usr/local/libexec/offboard/node';
// offboard's installed CLI; `vault run --label` exists when this file knows the flag
export const OFFBOARD_CLI = '/usr/local/libexec/offboard/app/lib/vault-cli.mjs';

export interface PathProbe {
  lstat(path: string): { uid: number; mode: number; isSymbolicLink(): boolean; isFile(): boolean };
  read(path: string): Buffer;
}
const realProbe: PathProbe = { lstat: path => lstatSync(path), read: path => readFileSync(path) };

/**
 * Why `path` could be changed by someone other than root, or null when it cannot: the file and every folder above it
 * must be owned by root, writable by nobody else, and not symlinks.
 */
export function rootTrustProblem(path: string, probe: PathProbe = realProbe): string | null {
  let current = path;
  for (;;) {
    let st: ReturnType<PathProbe['lstat']>;
    try {
      st = probe.lstat(current);
    } catch {
      return `${current} does not exist`;
    }
    if (st.isSymbolicLink()) return `${current} is a symlink`;
    if (st.uid !== 0) return `${current} is not owned by root`;
    if (st.mode & 0o022) return `${current} can be written by others than root`;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export type RootMaskerState =
  | { state: 'current'; path: string; hash: string }
  | { state: 'missing' }
  | { state: 'stale'; why: string }
  | { state: 'untrusted'; why: string };

/**
 * Is the root masker installed, root-owned all the way up, run by offboard's root-owned node, and does it speak this
 * Ava Brain's masker protocol? Only root can have put it there, so its exact bytes need not match this build: an Ava
 * update does not ask for sudo again unless the protocol changed.
 */
export function rootMaskerState(opts: { path?: string; node?: string; probe?: PathProbe }): RootMaskerState {
  const path = opts.path ?? ROOT_MASKER;
  const node = opts.node ?? OFFBOARD_NODE;
  const probe = opts.probe ?? realProbe;
  try {
    probe.lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' };
  }
  const problem = rootTrustProblem(path, probe) ?? rootTrustProblem(node, probe);
  if (problem) return { state: 'untrusted', why: problem };
  let content: Buffer;
  try {
    content = probe.read(path);
  } catch {
    return { state: 'untrusted', why: `${path} cannot be read` };
  }
  const text = content.toString('utf8');
  if (!text.startsWith(`#!${node}\n`)) return { state: 'untrusted', why: `${path} is not run by ${node}` };
  if (!text.includes(MASK_PROTOCOL))
    return { state: 'stale', why: `${path} is from an Ava Brain that talks to it differently` };
  return { state: 'current', path, hash: sha256(content) };
}

export type MaskerChoice = { path: string; hash: string; root: boolean } | { refuse: string };

/**
 * The masker a run uses: the root one when installed (and only it: a changed or untrusted one refuses the run rather
 * than falling back to a file Avi's own programs can edit); ~/.ava-keys/mask when no root one is installed.
 */
export function pickMasker(opts: {
  packageDir: string;
  nodePath: string;
  home?: string;
  rootPath?: string;
  probe?: PathProbe;
}): MaskerChoice {
  const root = rootMaskerState({ path: opts.rootPath, probe: opts.probe });
  if (root.state === 'current') return { path: root.path, hash: root.hash, root: true };
  if (root.state === 'stale' || root.state === 'untrusted')
    return {
      refuse: `the root-owned masker cannot be used: ${root.why}. Avi needs to run the Ava Keys hardening script again (docs/ava-keys.md, "Hardening"); nothing ran.`,
    };
  const user = ensureMasker(opts);
  return { path: user.path, hash: user.hash, root: false };
}

/** Does the installed offboard know `vault run --label`? Reads its root-owned CLI; false when it cannot tell. */
export function vaultHasLabel(cli: string = OFFBOARD_CLI): boolean {
  try {
    return readFileSync(cli, 'utf8').includes('"--label"');
  } catch {
    return false;
  }
}

/** Is offboard's vault installed root-owned (the only place Ava Keys gets values from)? */
export function vaultInstalled(bin: string = VAULT_BIN): boolean {
  try {
    const st = statSync(bin);
    return st.isFile() && st.uid === 0;
  } catch {
    return false;
  }
}

/** The command an agent starts: this node running this Ava Brain bundle with `keys-mcp`. */
export function serverCommand(nodePath: string, packageDir: string): string[] {
  return [nodePath, join(packageDir, 'dist', 'nex-brain.mjs'), 'keys-mcp'];
}

export function findClaude(home: string = homedir()): string | null {
  for (const path of [
    join(home, '.local', 'bin', 'claude'),
    join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ]) {
    if (existsSync(path)) return path;
  }
  return null;
}

/** Register with Claude Code at user scope, replacing an older ava-keys entry. */
export async function registerClaude(
  runner: ProcessRunner,
  opts: { claude: string; command: string[]; home: string },
): Promise<string> {
  const env = {
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    HOME: opts.home,
    LANG: 'en_US.UTF-8',
    NO_COLOR: '1',
  };
  const existing = await runner(opts.claude, ['mcp', 'get', MCP_NAME], { env, timeoutMs: 30_000 });
  if (existing.code === 0)
    await runner(opts.claude, ['mcp', 'remove', '--scope', 'user', MCP_NAME], { env, timeoutMs: 30_000 });
  const added = await runner(opts.claude, ['mcp', 'add', '--scope', 'user', MCP_NAME, '--', ...opts.command], {
    env,
    timeoutMs: 30_000,
  });
  if (added.code !== 0)
    throw new Error(`claude mcp add failed: ${added.stderr.trim().slice(0, 300) || `exit ${added.code}`}`);
  return existing.code === 0
    ? 'Claude Code: replaced the ava-keys MCP server (user scope)'
    : 'Claude Code: added the ava-keys MCP server (user scope)';
}

/** Take the Claude Code registration out (user scope); a no-op when it is not there. */
export async function removeClaude(runner: ProcessRunner, opts: { claude: string; home: string }): Promise<string> {
  const env = {
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    HOME: opts.home,
    LANG: 'en_US.UTF-8',
    NO_COLOR: '1',
  };
  const existing = await runner(opts.claude, ['mcp', 'get', MCP_NAME], { env, timeoutMs: 30_000 });
  if (existing.code !== 0) return 'Claude Code: not registered';
  const removed = await runner(opts.claude, ['mcp', 'remove', '--scope', 'user', MCP_NAME], { env, timeoutMs: 30_000 });
  return removed.code === 0
    ? 'Claude Code: removed the ava-keys MCP server'
    : `Claude Code: could not remove it (${removed.stderr.trim().slice(0, 200) || `exit ${removed.code}`})`;
}

/** Delete the masker (and its folder when nothing else is in it). */
export function removeMasker(home: string = homedir()): string {
  const path = maskPathOf(home);
  if (!existsSync(path)) return 'Masker: not installed';
  const dir = join(path, '..');
  chmodSync(dir, 0o700);
  chmodSync(path, 0o700);
  rmSync(path);
  try {
    rmdirSync(dir); // only succeeds when empty
  } catch {
    // other files (the registrations manifest) remain
  }
  return `Masker: removed ${path}`;
}
