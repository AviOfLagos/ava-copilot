import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Where Ava may read and write files on this Mac. Plain code decides, never a model, a page or a message.
 *
 * Denied for reading and writing, wherever they are, unless he grants that one request with his own click:
 * - Ava's own code: any checkout of her repository (found by its git remote), and her app bundle;
 * - Ava Brain's own folder (its tokens and database) and the companion package it runs from;
 * - `.git` folders, `.env` files, keys and certificates, and the folders that hold logins and keychains.
 *
 * Paths are resolved through links first, so a link cannot point a path inside an allowed folder at a denied one.
 */

export type PathOp = 'read' | 'write';

/** Tells his permission log that a file or folder was refused: where (knowledge, WhatsApp, twin), the path, and why. */
export type BlockedReport = (place: 'knowledge' | 'whatsapp' | 'twin', path: string, why: string) => void;

export interface PathGuardOptions {
  home?: string;
  // Ava Brain's data folder (its tokens and database); left out where the caller has none
  dataDir?: string;
  // Ava's own code: the companion package, the app bundle, a source checkout Ava Brain runs from
  ownRoots?: readonly string[];
}

export type PathVerdict =
  | { ok: true; path: string }
  | { ok: false; reason: 'protected' | 'invalid'; path: string; why: string; message: string };

// Folders anywhere whose contents are logins, keys or a repository's history
const DENIED_SEGMENTS = new Set([
  '.git',
  '.ssh',
  '.gnupg',
  '.aws',
  '.kube',
  '.docker',
  '.ava-keys',
  '.claude',
  '.vercel',
]);
// Under the home folder: where macOS and tools keep logins, keychains and cookies
export const DENIED_HOME = [
  'Library/Keychains',
  'Library/Cookies',
  'Library/Application Support/com.apple.TCC',
  'Library/Application Support/com.vercel.cli',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/BraveSoftware',
  '.config/gh',
  '.config/gcloud',
  '.local/share/keyrings',
  '.vercel-accounts',
];
// File names that hold secrets
const DENIED_FILE = [
  /^\.env(\..*)?$/i,
  /^\.netrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.git-credentials$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|keychain|keychain-db|kdbx)$/i,
];
// What a git remote of Ava's own repository looks like (this fork, its old name and its upstream)
const OWN_REMOTE = /github\.com[:/][^/\s]+\/(ava-copilot|nex-copilot|nanobrowser)(\.git)?\/?(\s|$)/im;
// An app bundle of Ava's
const OWN_BUNDLE = /(^|\/)(Ava|Avi Copilot|Ava Copilot|Avi Brain|Ava Brain)[^/]*\.app(\/|$)/i;

// macOS folders ignore case: compared in lower case, so ~/library/keychains is ~/Library/Keychains
const inside = (child: string, parent: string) => {
  const rel = relative(parent.toLowerCase(), child.toLowerCase());
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** The path through every link, as far as it exists; the part that does not exist yet is kept as given. */
export function realPath(path: string): string {
  let head = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try {
      // .native gives the name as the disk has it, case included
      return join(realpathSync.native(head), ...tail.reverse());
    } catch {
      const parent = dirname(head);
      if (parent === head) return resolve(path);
      tail.push(head.slice(parent.length).replace(/^\/+/, ''));
      head = parent;
    }
  }
}

/** The git folder of a working tree's `.git` entry: a folder, or a worktree's file naming one. */
function gitConfigOf(dotGit: string): string | null {
  try {
    if (statSync(dotGit).isDirectory()) return join(dotGit, 'config');
    const line = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    if (!line) return null;
    const gitDir = resolve(dirname(dotGit), line);
    // A worktree's own folder is .git/worktrees/<name>; its config is the main repository's
    const common = existsSync(join(gitDir, 'commondir'))
      ? resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
      : gitDir;
    return join(common, 'config');
  } catch {
    return null;
  }
}

/** The checkout of Ava's own repository that holds the path (the nearest `.git` above it names her remote), or null. */
export function ownCheckoutOf(path: string): string | null {
  let dir = path;
  for (;;) {
    const dotGit = join(dir, '.git');
    if (existsSync(dotGit)) {
      const config = gitConfigOf(dotGit);
      try {
        return config !== null && OWN_REMOTE.test(readFileSync(config, 'utf8')) ? dir : null;
      } catch {
        return null;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Whether the path is inside a checkout of Ava's own repository. */
export function inOwnRepository(path: string): boolean {
  return ownCheckoutOf(path) !== null;
}

/**
 * Why a path is protected, in his words, or null. Checked on the resolved path, so `..` and links are already gone.
 */
export function protectedWhy(path: string, options: PathGuardOptions): string | null {
  const home = options.home ?? homedir();
  const real = realPath(path);
  const parts = real.split(sep).filter(Boolean);
  if (parts.some(part => DENIED_SEGMENTS.has(part.toLowerCase())))
    return 'a folder that holds logins, keys or code history';
  const name = parts.at(-1) ?? '';
  if (DENIED_FILE.some(pattern => pattern.test(name))) return 'a file that holds secrets';
  if (DENIED_HOME.some(item => inside(real, realPath(join(home, item))))) return 'where your Mac keeps logins';
  if (options.dataDir && inside(real, realPath(options.dataDir))) return 'Ava Brain’s own folder';
  if (OWN_BUNDLE.test(real)) return 'Ava’s app';
  for (const root of options.ownRoots ?? []) if (inside(real, realPath(root))) return 'Ava’s own code';
  if (inOwnRepository(real)) return 'Ava’s own code';
  return null;
}

/**
 * Whether one read or write of `path` may go ahead. `root`, when given, is the folder the caller is confined to: the
 * resolved path must stay inside it. `granted` is his click on this one request ("Allow this once" on a protected
 * folder); it lifts the protected list, never the root.
 */
export function checkPath(
  path: string,
  op: PathOp,
  options: PathGuardOptions & { root?: string; granted?: boolean },
): PathVerdict {
  if (typeof path !== 'string' || !path || path.includes('\0')) {
    return { ok: false, reason: 'invalid', path: String(path), why: 'not a path', message: 'That is not a path.' };
  }
  const real = realPath(options.root && !isAbsolute(path) ? join(options.root, path) : path);
  if (options.root && !inside(real, realPath(options.root))) {
    return {
      ok: false,
      reason: 'protected',
      path: real,
      why: 'outside the allowed folder',
      message: `Ava may not ${op} outside the folder she was given.`,
    };
  }
  const why = options.granted ? null : protectedWhy(real, options);
  if (why) {
    return {
      ok: false,
      reason: 'protected',
      path: real,
      why,
      message: `Ava may not ${op} ${why}. Only you can allow that, from Ava’s window.`,
    };
  }
  return { ok: true, path: real };
}
