import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DENIED_HOME, ownCheckoutOf, realPath } from '../security/paths';

/**
 * A local MCP server runs as him, so without a fence a filesystem server could read his keys or Ava's own code.
 * On macOS each server starts under `sandbox-exec` with a profile that denies reading and writing:
 * - the folders that hold logins and keys (`~/.ssh`, `~/.aws`, keychains, browser cookies, …);
 * - secret files anywhere (`.env`, `.netrc`, `.npmrc`, private keys and certificates);
 * - Ava Brain's own folder (tokens, database, `mcp.json`), Ava's app bundles and the checkout Ava Brain runs from.
 * It also never writes what would later run outside the fence (login items, shell start-up files, git settings and
 * hooks), never starts launchctl, crontab, at or osascript, and never reaches the keychain or Docker's socket. A server
 * that speaks to launchd over XPC by itself is not stopped by this profile. Everything else (the network, the rest of his files) stays as the server needs it. The same list as
 * `security/paths.ts`, as a second wall at the operating system: plain code, never a model.
 */

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

// Folders and files in his home that hold logins, keys or what he typed (on top of security/paths.ts)
const SECRET_DIRS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  // Also the Docker socket: a container could mount his whole home
  '.docker',
  '.ava-keys',
  '.claude',
  '.vercel',
  '.terraform.d',
  '.config/op',
  '.cargo/credentials',
  '.cargo/credentials.toml',
  '.zsh_history',
  '.bash_history',
  '.zsh_sessions',
  'Library/Application Support/Claude',
  'Library/Application Support/Firefox',
  'Library/Application Support/Arc',
  'Library/Application Support/Microsoft Edge',
  'Library/Application Support/Google',
];

// What runs later outside the fence, so a server may read it but never change it: login items, shell start-up
// files and git's own settings (hooks, fsmonitor)
const NO_WRITE_HOME = [
  'Library/LaunchAgents',
  'Library/LaunchDaemons',
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.zlogin',
  '.bashrc',
  '.bash_profile',
  '.bash_login',
  '.zlogout',
  '.profile',
  '.gitconfig',
  '.config/git',
  '.config/fish',
  '.ssh',
];

/** A regex that ignores case the only way SBPL can: each letter as [xX] (SBPL has no (?i)). */
export function anyCase(pattern: string): string {
  return pattern.replace(/\\.|[a-z]/gi, part =>
    part.length === 1 ? `[${part.toLowerCase()}${part.toUpperCase()}]` : part,
  );
}

export interface McpSandboxOptions {
  home?: string;
  dataDir: string;
  // Ava's own code; defaults to the companion package and the checkout it sits in
  ownRoots?: readonly string[];
}

/** A path as an SBPL string literal. */
const literal = (path: string) => `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The companion package Ava Brain runs from, and the checkout of Ava's repository around it, if any. */
export function defaultOwnRoots(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  // src/mcp or dist/mcp → the package
  const pkg = join(here, '..', '..');
  const checkout = ownCheckoutOf(pkg);
  return checkout ? [pkg, checkout] : [pkg];
}

/** The sandbox profile (SBPL) for one MCP server. */
export function mcpSandboxProfile(options: McpSandboxOptions): string {
  const home = realPath(options.home ?? homedir());
  const places = new Set<string>([
    ...SECRET_DIRS.map(dir => join(home, dir)),
    ...DENIED_HOME.map(dir => join(home, dir)),
    options.dataDir,
    ...(options.ownRoots ?? defaultOwnRoots()),
  ]);
  const subpaths = [...places].map(path => `(subpath ${literal(realPath(path))})`).join('\n    ');
  const noWrite = NO_WRITE_HOME.map(item => `(subpath ${literal(realPath(join(home, item)))})`).join('\n    ');
  const regex = (pattern: string) => `(regex #"${anyCase(pattern)}")`;
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-read* file-write*',
    `    ${subpaths}`,
    // Login and key folders, wherever they are (macOS ignores case, so the patterns do too)
    `    ${regex('/\\.(ssh|gnupg|aws|kube|ava-keys)(/|$)')}`,
    // Secret files, wherever they are
    `    ${regex('/(\\.env(\\.[^/]*)?|\\.netrc|\\.npmrc|\\.pypirc|\\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\\.pub)?)$')}`,
    `    ${regex('\\.(pem|key|p12|pfx|keychain|keychain-db|kdbx)$')}`,
    // Ava's app bundles
    `    ${regex('/(ava|avi copilot|ava copilot|avi brain|ava brain)[^/]*\\.app(/|$)')})`,
    // What would run later without the fence: never written
    '(deny file-write*',
    `    ${noWrite}`,
    `    ${regex('/\\.git/(hooks|config)(/|$)')})`,
    // The keychain (where gh, git and browsers keep their logins) and Docker's socket are never reached
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))',
    '(deny network-outbound (literal "/private/var/run/docker.sock") (literal "/var/run/docker.sock")',
    `    ${regex('/\\.(docker|orbstack|colima|lima)/.*\\.sock$')})`,
    // Tools that start something later, outside the fence (a server talking to launchd over XPC itself is not
    // stopped by this; the write-denies above keep it from leaving files that would run)
    '(deny process-exec (literal "/bin/launchctl") (literal "/usr/bin/crontab") (literal "/usr/bin/at")',
    '    (literal "/usr/bin/osascript") (literal "/usr/bin/batch"))',
    '',
  ].join('\n');
}

/**
 * The command that starts a server inside the fence: `sandbox-exec -p <profile> <command> <args…>`. Where there is no
 * sandbox-exec (not macOS) the command is returned as it is and `sandboxed` is false, so the caller can say so.
 */
export function sandboxedCommand(
  command: string,
  args: readonly string[],
  options: McpSandboxOptions & { platform?: NodeJS.Platform; exists?: (path: string) => boolean },
): { command: string; args: string[]; sandboxed: boolean } {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  if (platform !== 'darwin' || !exists(SANDBOX_EXEC)) return { command, args: [...args], sandboxed: false };
  return { command: SANDBOX_EXEC, args: ['-p', mcpSandboxProfile(options), command, ...args], sandboxed: true };
}
