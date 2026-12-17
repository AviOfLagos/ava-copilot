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
 * Everything else (the network, the rest of his files) stays as the server needs it. The same list as
 * `security/paths.ts`, as a second wall at the operating system: plain code, never a model.
 */

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

// Folders in his home that hold logins or keys
const SECRET_DIRS = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.ava-keys', '.claude', '.vercel'];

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
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-read* file-write*',
    `    ${subpaths}`,
    // Login and key folders, wherever they are
    '    (regex #"/\\.(ssh|gnupg|aws|kube|ava-keys)(/|$)")',
    // Secret files, wherever they are
    '    (regex #"/(\\.env(\\.[^/]*)?|\\.netrc|\\.npmrc|\\.pypirc|\\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\\.pub)?)$")',
    '    (regex #"\\.(pem|key|p12|pfx|keychain|keychain-db|kdbx)$")',
    // Ava's app bundles
    '    (regex #"/(Ava|Avi Copilot|Ava Copilot|Avi Brain|Ava Brain)[^/]*\\.app(/|$)"))',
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
