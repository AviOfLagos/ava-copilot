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
 * It also never writes the best-known places that run later outside the fence (login items, shell start-up files, git settings and
 * hooks), and never reaches the keychain or Docker's socket.
 *
 * Nothing it starts may run outside the fence (#451). Denying tools by path alone is not enough, since any binary can
 * ask macOS to start something for it, so the doors themselves are shut, whichever binary knocks:
 * - LaunchServices (`lsopen`: `open`, NSWorkspace, LSOpen…), which would start an app or a `.command` file as him;
 * - Apple events (`appleevent-send`), which would tell Terminal or another app to run a command;
 * - launchd jobs (`job-creation`; launchd also refuses a sandboxed caller on its own);
 * - the XPC services that run shortcuts and register login items or background tasks.
 * The tools that do the same (launchctl, crontab, at, osascript, open, shortcuts, automator, osacompile) are refused
 * by path as well. A copy of one placed elsewhere does not get round that: macOS kills a copied Apple tool at launch
 * (launch constraints), and SBPL cannot match a signing identity on exec, so path plus the shut doors is the fence.
 * A server that wants to open a sign-in page in the browser cannot; it should print the link instead.
 * Not covered (a denylist cannot): other files he can write that something runs later (scripts a LaunchAgent starts,
 * tools in a writable bin folder, node_modules), and local services that run commands for any caller on loopback.
 * Everything else (the network, the rest of his files) stays as the server needs it. The same list as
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

// Tools that start something outside the fence or later (copies are killed by macOS launch constraints)
export const LAUNCHER_TOOLS = [
  '/bin/launchctl',
  '/usr/bin/crontab',
  '/usr/bin/at',
  '/usr/bin/batch',
  '/usr/bin/osascript',
  '/usr/bin/osacompile',
  '/usr/bin/open',
  '/usr/bin/shortcuts',
  '/usr/bin/automator',
];

// XPC services that run shortcuts, or register login items and background tasks, for whoever asks
export const LAUNCHER_SERVICES = [
  'com.apple.siri.VoiceShortcuts.xpc',
  'com.apple.linkd.autoShortcut',
  'com.apple.backgroundtaskmanagementagent',
  'com.apple.xpc.loginitemregisterd',
  'com.apple.xpc.smd',
];
const LAUNCHER_SERVICE_PREFIXES = ['com.apple.WorkflowKit.', 'com.apple.backgroundtaskmanagement.'];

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
    // Nothing starts outside the fence (#451): the doors any binary would use are shut, not only the tools' paths
    '(deny lsopen)',
    '(deny appleevent-send)',
    '(deny job-creation)',
    `(deny mach-lookup ${LAUNCHER_SERVICES.map(name => `(global-name ${literal(name)})`).join(' ')}`,
    `    ${LAUNCHER_SERVICE_PREFIXES.map(name => `(global-name-prefix ${literal(name)})`).join(' ')})`,
    `(deny process-exec ${LAUNCHER_TOOLS.map(path => `(literal ${literal(path)})`).join(' ')})`,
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
