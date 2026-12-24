import { createHash } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DENIED_HOME, ownCheckoutOf, protectedWhy, realPath } from '../security/paths';
import { readCrontab, readPlistCached, runsLaterPlaces } from './runsLater';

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
 *
 * It changes files only where it may (#464): the folder Ava makes for it (`~/Library/Application Support/Ava MCP/
 * <name>-<hash>`, where its npm, uv, pip and other caches and its TMPDIR live, and where it runs unless mcp.json names a
 * `cwd`), its `cwd` when allowed, temp (/tmp, /var/tmp and his TMPDIR), devices (/dev) and the folders mcp.json lists
 * for it in `allowWrite`. A `cwd` or entry is refused (writeRefusedWhy, and logged) when it is not a plain full path,
 * goes through a link, is his home or holds it, holds or sits in his logins and keys, Ava's own files, Ava's folders
 * for servers, what runs at login or his tool folders (~/.local/bin, ~/.cargo, ~/.nvm, ~/.vscode…), is in temp, or is
 * an app or system folder (/Applications, /Library, /System, /usr, /opt, /etc). This is one more deny, never an allow,
 * so every other deny still wins inside these folders. The writable folders and those above them may not be removed,
 * renamed or made, so a server cannot swap one for a link and be handed another folder at its next start, Ava does
 * not start a server whose own folder is a link, and macOS refuses a hard link to a file the server may not write.
 * Coding agents' scratch folders in /tmp (`/tmp/claude-<uid>`) are never written, and preferences cannot be changed
 * through cfprefsd (its service is shut; `user-preference-write` alone does not stop it).
 * What runs later outside the fence is not written either (#464, the deterministic part, read when the profile is built,
 * so at each server start; runsLater.ts):
 * - every job in his LaunchAgents (`~/Library/LaunchAgents`, `/Library/LaunchAgents`, read with plutil) and his crontab
 *   (`crontab -l`): its program and every path named in its arguments, its inline code (`sh -c`, `node -e`) and its
 *   environment (PATH folders in his home, NODE_PATH, PYTHONPATH, NODE_OPTIONS, BASH_ENV), also a path that does not
 *   exist yet (it may not be made). For a script the folder it runs from as a whole: the folder of an interpreter's
 *   first path or of a `#!` program, a folder inline code `cd`s to, an interpreter's WorkingDirectory, for node, deno
 *   or bun the project around it (nearest package.json with node_modules); for any file its Python venv, its app
 *   bundle and the interpreter its `#!` names in his home. The folders above each may not be renamed, replaced or made.
 *   A folder that is his home, holds it, sits near the top of the disk or is one of his home's big folders (Desktop,
 *   Documents, Library, Application Support…) is never denied as a whole: only the files named in it.
 * - his own bin folders (`~/.local/bin`, `~/bin`, every `~/.<name>/bin`, the usual bun, cargo, go, pnpm, volta and
 *   shim folders, and those on Ava Brain's PATH) and the files their links point to; the Homebrew and MacPorts prefixes
 *   (`/opt/homebrew`, `/usr/local`, `/opt/local`) as a whole.
 * Local services that run commands for a caller are not reached (#464): Postgres 5432, Redis 6379, MySQL 3306, MongoDB
 * 27017 and the Node and Chrome debuggers 9229 and 9222, on any address (SBPL's "localhost" filter misses IPv4-mapped
 * addresses such as ::ffff:127.0.0.1, and the Mac's own LAN address reaches the same service), plus the Unix sockets
 * Postgres, MySQL, MongoDB and Redis put in /tmp. A server that needs one of these ports (a Postgres server, a browser
 * driver) names it in mcp.json: `"allowPorts": [5432]`.
 * Still not covered: what runs later from inside the folders a server may change (temp, its `cwd`, its allowWrite
 * folders: denied above where it is known, never by guess), anything the user later runs from a folder he gave a
 * server, a link swapped in the moment between the check and the start, and every other loopback service (other ports,
 * other sockets).
 * Everything else (the network, reading the rest of his files) stays as the server needs it. The same list as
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

// Local services that run a program for a caller they trust (trust auth, a superuser role, a debugger)
export const COMMAND_PORTS = [5432, 6379, 3306, 27017, 9229, 9222] as const;
// The Unix sockets the same services put in /tmp by default (matched by the real file, so links do not get round it)
const COMMAND_SOCKETS: Record<number, readonly string[]> = {
  5432: ['/private/tmp/.s.PGSQL.5432'],
  6379: ['/private/tmp/redis.sock'],
  3306: ['/private/tmp/mysql.sock', '/private/tmp/mysqlx.sock'],
  27017: ['/private/tmp/mongodb-27017.sock'],
};
// Where package managers keep the tools he runs
const TOOL_PREFIXES = ['/opt/homebrew', '/usr/local', '/opt/local'];

export interface McpSandboxOptions {
  home?: string;
  dataDir: string;
  // Ava's own code; defaults to the companion package and the checkout it sits in
  ownRoots?: readonly string[];
  // Ports of COMMAND_PORTS this server may reach (mcp.json `allowPorts`); anything else here is ignored
  allowPorts?: readonly number[];
  // Where LaunchAgents and the crontab are read from and how; tests point these elsewhere
  launchAgentDirs?: readonly string[];
  readPlist?: (file: string) => unknown;
  crontab?: string;
  // The folder Ava made for this server (mcpOwnFolder), always writable: its caches and temp files live there
  serverFolder?: string;
  // Its working folder from mcp.json, writable when writeRefusedWhy allows it
  ownFolder?: string;
  // More folders it may change (mcp.json `allowWrite`); an entry writeRefusedWhy refuses is left out
  allowWrite?: readonly string[];
}

// Places outside his home a server may never be given (apps, system and tool folders run later or are the system)
const NEVER_WRITABLE = [
  '/Applications',
  '/Library',
  '/System',
  '/usr',
  '/bin',
  '/sbin',
  '/opt',
  '/etc',
  '/private/etc',
];
const AVA_MCP_FOLDERS = 'Library/Application Support/Ava MCP';
// Folders in his home whose tools he runs later (the runs-later deny covers what it finds there; these are never given)
const HOME_TOOLS = [
  'Applications',
  '.local/bin',
  'bin',
  '.cargo',
  '.bun',
  '.deno',
  '.nvm',
  '.volta',
  '.pyenv',
  '.rbenv',
  'go/bin',
  'Library/pnpm',
  '.vscode',
  '.cursor',
];

/**
 * The folder Ava makes for one server: `~/Library/Application Support/Ava MCP/<name>-<hash of the exact name>`, outside
 * Ava Brain's own folder, so two names never share one. Its caches (npm, uv, pip…) and temp files live there, and it
 * is its working folder when mcp.json gives none.
 */
export function mcpOwnFolder(name: string, home: string = homedir()): string {
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 10);
  return join(home, AVA_MCP_FOLDERS, `${name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60)}-${hash}`);
}

/** Whether a path goes through a link anywhere along it (the system's own /tmp, /var and /etc aside). */
function throughLink(path: string): boolean {
  const parts = path.split('/').filter(Boolean);
  for (let i = 1; i <= parts.length; i++) {
    const prefix = `/${parts.slice(0, i).join('/')}`;
    if (i === 1 && ['/tmp', '/var', '/etc'].includes(prefix)) continue;
    try {
      if (lstatSync(prefix).isSymbolicLink()) return true;
    } catch {
      // Not there (yet): nothing further to follow
      return false;
    }
  }
  return false;
}

/**
 * Why a folder may not be made writable for a server (its working folder or an allowWrite entry), or null if it may.
 * Refused: anything not a plain full path; the whole disk, his home or a folder holding it; anything protected
 * (security/paths.ts); a folder holding or inside his logins and keys, Ava's own files, Ava Brain's folder or what runs
 * at login; Ava's folders for servers; temp (already writable, and any server could swap a folder there); a path
 * through a link (a server could have made it, and be handed another folder); and apps, system and tool folders.
 * Checked on the real path as well, so `..` does not get round it.
 */
export function writeRefusedWhy(
  path: string,
  options: { home?: string; dataDir?: string; ownRoots?: readonly string[] },
): string | null {
  if (typeof path !== 'string' || !isAbsolute(path) || /[\u0000-\u001f\u007f]/.test(path)) return 'not a full path';
  if (throughLink(resolve(path))) return 'it goes through a link';
  const home = realPath(options.home ?? homedir());
  const real = realPath(path);
  if (real === '/') return 'the whole disk';
  if (real === home || home.startsWith(`${real}/`)) return 'his whole home folder';
  const why = protectedWhy(real, { home, dataDir: options.dataDir, ownRoots: options.ownRoots });
  if (why) return why;
  const overlaps = (guarded: string) =>
    guarded === real || guarded.startsWith(`${real}/`) || real.startsWith(`${guarded}/`);
  const guarded = [
    ...[...SECRET_DIRS, ...DENIED_HOME, ...NO_WRITE_HOME, ...HOME_TOOLS, AVA_MCP_FOLDERS].map(dir =>
      realPath(join(home, dir)),
    ),
    ...(options.dataDir ? [realPath(options.dataDir)] : []),
    ...(options.ownRoots ?? []).map(realPath),
  ];
  if (guarded.some(overlaps)) return 'it holds logins, keys, Ava’s own files, tools or what runs at login';
  if (tempFolders().some(temp => temp === real || real.startsWith(`${temp}/`))) return 'temp is writable already';
  if (NEVER_WRITABLE.map(realPath).some(overlaps)) return 'apps, the system or installed tools';
  return null;
}

/** Folders above a path, nearest first, without the root. */
function parentsOf(path: string): string[] {
  const out: string[] = [];
  for (let up = dirname(path); up !== dirname(up); up = dirname(up)) out.push(up);
  return out;
}

/** Temp folders every program writes: /tmp, /var/tmp and his TMPDIR (only its T folder under /var/folders). */
function tempFolders(): string[] {
  return [...new Set(['/private/tmp', '/private/var/tmp', realPath(tmpdir())])];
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
  const later = runsLaterPlaces({
    home,
    launchAgentDirs: options.launchAgentDirs ?? [join(home, 'Library/LaunchAgents'), '/Library/LaunchAgents'],
    readPlist: options.readPlist ?? readPlistCached,
    crontab: options.crontab ?? readCrontab(),
    path: process.env.PATH,
  });
  const laterLines = [
    ...[...TOOL_PREFIXES, ...later.folders].map(path => `(subpath ${literal(path)})`),
    ...[...later.files, ...later.parents].map(path => `(literal ${literal(path)})`),
  ];
  // Only ports from our own list are ever written into the profile; allowPorts can only take some away
  const allowed = new Set(
    (options.allowPorts ?? []).filter(port => Number.isInteger(port) && port >= 1 && port <= 65535),
  );
  const deniedPorts = COMMAND_PORTS.filter(port => !allowed.has(port));
  const portLines = deniedPorts.flatMap(port => [
    `(remote ip "*:${port}")`,
    ...(COMMAND_SOCKETS[port] ?? []).map(path => `(literal ${literal(path)})`),
  ]);
  // Writes only where it may (#464): its own folder, temp, devices and allowWrite. Every deny here still wins inside
  // them, since this is one more deny, never an allow
  const fence = { home, dataDir: options.dataDir, ownRoots: options.ownRoots ?? defaultOwnRoots() };
  const writable = [
    '/dev',
    ...tempFolders(),
    ...(options.serverFolder ? [realPath(options.serverFolder)] : []),
    ...[...(options.ownFolder ? [options.ownFolder] : []), ...(options.allowWrite ?? [])]
      .filter(path => writeRefusedWhy(path, fence) === null)
      .map(realPath),
  ];
  return [
    '(version 1)',
    '(allow default)',
    `(deny file-write* (require-all\n    ${[...new Set(writable)].map(path => `(require-not (subpath ${literal(path)}))`).join('\n    ')}))`,
    // A writable folder and the folders above it may not be removed, renamed or made, so a server cannot swap one for a
    // link and be given another folder at its next start; files inside stay writable
    `(deny file-write*\n    ${[...new Set(writable.filter(path => path !== '/dev').flatMap(path => [path, ...parentsOf(path)]))].map(path => `(literal ${literal(path)})`).join('\n    ')})`,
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
    // Coding agents' scratch folders, whose scripts they run and whose files they read back
    `    ${regex('^/private/tmp/claude-[0-9]+(/|$)')}`,
    `    ${regex('/\\.git/(hooks|config)(/|$)')})`,
    // What his LaunchAgents and his tools run later (#464): never written, and their folders never swapped
    `(deny file-write*\n    ${laterLines.join('\n    ')})`,
    // The keychain (where gh, git and browsers keep their logins) and Docker's socket are never reached
    '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))',
    // Preferences are written by cfprefsd, outside the fence, so a server could set what Terminal or another app runs
    // at its next start: its service is shut (deny user-preference-write alone does not stop that)
    '(deny mach-lookup (global-name "com.apple.cfprefsd.agent") (global-name "com.apple.cfprefsd.daemon"))',
    '(deny network-outbound (literal "/private/var/run/docker.sock") (literal "/var/run/docker.sock")',
    `    ${regex('/\\.(docker|orbstack|colima|lima)/.*\\.sock$')})`,
    // Nothing starts outside the fence (#451): the doors any binary would use are shut, not only the tools' paths
    '(deny lsopen)',
    '(deny appleevent-send)',
    '(deny job-creation)',
    `(deny mach-lookup ${LAUNCHER_SERVICES.map(name => `(global-name ${literal(name)})`).join(' ')}`,
    `    ${LAUNCHER_SERVICE_PREFIXES.map(name => `(global-name-prefix ${literal(name)})`).join(' ')})`,
    `(deny process-exec ${LAUNCHER_TOOLS.map(path => `(literal ${literal(path)})`).join(' ')})`,
    // Local services that run commands for a caller (#464), unless mcp.json allows the port for this server.
    // An empty (deny network-outbound) would deny everything, so it is left out when every port is allowed
    ...(portLines.length > 0 ? [`(deny network-outbound\n    ${portLines.join('\n    ')})`] : []),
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
