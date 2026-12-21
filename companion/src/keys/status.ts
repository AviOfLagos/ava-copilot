/**
 * list_secrets and get_status: what the vault holds by name, and whether Ava Keys is ready. Names and booleans only;
 * no value is read, no Touch ID prompt is shown (`offboard-vault list` never decrypts).
 */
import { connect } from 'node:net';
import type { DiagnosticEntry } from '@protocol';
import { readRing } from '../diagnostics/ring';
import { existsSync, readFileSync } from 'node:fs';
import type { ProcessRunner } from '../sandbox/process';
import { loadAllowList } from './allow';
import {
  MCP_NAME,
  type PathProbe,
  findClaude,
  maskPathOf,
  maskSourceOf,
  maskerContent,
  rootMaskerState,
  sha256,
  vaultHasLabel,
  vaultInstalled,
} from './install';
import { VAULT_BIN, parseList, vaultEnv } from './run';

export interface SecretNames {
  /** { project: { env: [secret names] } } */
  projects: Record<string, Record<string, string[]>>;
  /** Set when the vault could not be read (not installed, locked out): `projects` is then empty */
  message?: string;
}

/** Projects, envs and secret names from `offboard-vault list`. */
export async function listSecrets(deps: {
  runner: ProcessRunner;
  home: string;
  vaultBin?: string;
}): Promise<SecretNames> {
  const result = await deps.runner(deps.vaultBin ?? VAULT_BIN, ['list'], {
    env: vaultEnv(deps.home, deps.home),
    timeoutMs: 20_000,
    cwd: deps.home,
  });
  if (result.code !== 0) {
    return {
      projects: {},
      message: `offboard-vault list failed: ${result.stderr.trim().slice(0, 200) || `exit ${result.code}`}`,
    };
  }
  const projects: SecretNames['projects'] = {};
  for (const [key, names] of parseList(result.stdout)) {
    const cut = key.lastIndexOf('/');
    if (cut <= 0) continue;
    (projects[key.slice(0, cut)] ??= {})[key.slice(cut + 1)] = names;
  }
  return { projects };
}

/** Is the masker on disk the one this Ava Brain ships? Reads only: unlike ensureMasker it never writes. */
export function maskerCurrent(opts: { packageDir: string; nodePath: string; home: string }): boolean {
  try {
    const source = maskSourceOf(opts.packageDir);
    const path = maskPathOf(opts.home);
    if (!existsSync(source) || !existsSync(path)) return false;
    return sha256(readFileSync(path)) === sha256(maskerContent(readFileSync(source, 'utf8'), opts.nodePath));
  } catch {
    return false;
  }
}

/** Does something answer on Ava Brain's port? A plain connect: no request, no token. */
export function portOpen(host: string, port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect({ host, port });
    const done = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export interface KeysStatus {
  brainUp: boolean;
  vaultInstalled: boolean;
  maskerCurrent: boolean;
  // Which masker runs (#60): 'root' (root-owned, the hardened one), 'user' (~/.ava-keys/mask), or why the root one is
  // refused ('root-stale', 'root-untrusted': runs are refused until the hardening script runs again)
  masker: 'root' | 'user' | 'root-stale' | 'root-untrusted';
  // offboard shows who and why on their own prompt line (`vault run --label`)
  promptLabel: boolean;
  // ~/.ava-keys/allow.json: none (any command), on, or broken (every run refused)
  allowList: 'none' | 'on' | 'broken';
  agents: { name: string; registered: boolean }[];
  // What failed quietly in Ava Brain (#177): counts by kind and the newest few, names only
  diagnostics: {
    counts: Record<string, number>;
    newest: { kind: string; name: string; count: number; lastAt: number }[];
  };
}

export interface StatusDeps {
  runner: ProcessRunner;
  packageDir: string;
  nodePath: string;
  home: string;
  /** Ava Brain's address, for the "is it up" check; defaults to the usual one */
  brain: { host: string; port: number };
  // Overridable in tests
  probe?: (host: string, port: number) => Promise<boolean>;
  vaultBin?: string;
  claudePath?: string | null;
  // Ava Brain's data folder, where its diagnostics ring is kept (#177)
  dataDir?: string;
  rootMaskerPath?: string;
  rootProbe?: PathProbe;
  vaultLabel?: () => boolean;
}

export async function getStatus(deps: StatusDeps): Promise<KeysStatus> {
  const claude = deps.claudePath === undefined ? findClaude(deps.home) : deps.claudePath;
  let registered = false;
  if (claude) {
    const env = {
      PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
      HOME: deps.home,
      LANG: 'en_US.UTF-8',
      NO_COLOR: '1',
    };
    registered =
      (await deps.runner(claude, ['mcp', 'get', MCP_NAME], { env, timeoutMs: 20_000 }).catch(() => ({ code: 1 })))
        .code === 0;
  }
  const root = rootMaskerState({ path: deps.rootMaskerPath, probe: deps.rootProbe });
  const masker =
    root.state === 'current'
      ? 'root'
      : root.state === 'missing'
        ? 'user'
        : root.state === 'stale'
          ? 'root-stale'
          : 'root-untrusted';
  return {
    brainUp: await (deps.probe ?? portOpen)(deps.brain.host, deps.brain.port),
    vaultInstalled: vaultInstalled(deps.vaultBin),
    maskerCurrent: masker === 'root' || (masker === 'user' && maskerCurrent(deps)),
    masker,
    promptLabel: (deps.vaultLabel ?? vaultHasLabel)(),
    allowList: loadAllowList(deps.home).state,
    agents: [{ name: 'claude-code', registered }],
    diagnostics: diagnosticsSummary(deps.dataDir ? readRing(deps.dataDir) : []),
  };
}

/** The ring as get_status says it: counts by kind and the newest ten, never a detail. */
export function diagnosticsSummary(entries: DiagnosticEntry[]): KeysStatus['diagnostics'] {
  const counts: Record<string, number> = {};
  for (const entry of entries) counts[entry.kind] = (counts[entry.kind] ?? 0) + entry.count;
  return {
    counts,
    newest: entries
      .slice(0, 10)
      .map(entry => ({ kind: entry.kind, name: entry.name, count: entry.count, lastAt: entry.lastAt })),
  };
}
