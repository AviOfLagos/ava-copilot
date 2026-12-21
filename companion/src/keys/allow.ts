/**
 * Per-project allow-lists for run_with_secrets (#60): which commands a vault project's secrets may start, and in which
 * folders. Optional: with no file, any command may be asked for (Avi's Touch ID prompt is still the check).
 *
 * ~/.ava-keys/allow.json
 *   {
 *     "projects": {
 *       "go-solar-me": {
 *         "commands": [["/opt/homebrew/bin/pnpm", "db:migrate"], ["printenv"]],
 *         "folders": ["/Users/me/code/go-solar-me"]
 *       },
 *       "*": { "commands": [] }
 *     }
 *   }
 *
 * - A project that is listed may start only a command whose program and first arguments match one entry (an entry is
 *   the program, absolute or a name looked up on the same PATH as the run, then the arguments it must start with).
 * - "folders", when given, limits the working folder to those folders or folders inside them (symlinks resolved).
 * - "*" applies to every project not listed by name. With "*": { "commands": [] }, unlisted projects run nothing.
 * - A file that is there but cannot be read as an allow-list refuses every run: a broken file never opens everything.
 *
 * What it is and is not: it stops an agent that plays by the rules from being talked into another command. It does not
 * stop a program with a shell running as Avi, which can edit this file like any other in ~/.ava-keys.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { keysDirOf } from './registry';
import { resolveCommand } from './run';

export const ALLOW_FILE = 'allow.json';
export const allowPathOf = (home: string = homedir()) => join(keysDirOf(home), ALLOW_FILE);

export interface ProjectRule {
  commands: string[][];
  folders?: string[];
}

export type AllowList =
  { state: 'none' } | { state: 'on'; projects: Record<string, ProjectRule> } | { state: 'broken'; why: string };

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');

/** Check the parsed file; the reason when it is not an allow-list. */
function parse(raw: unknown): { projects: Record<string, ProjectRule> } | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'not a JSON object';
  const projects = (raw as { projects?: unknown }).projects;
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return '"projects" is not an object';
  const out: Record<string, ProjectRule> = Object.create(null) as Record<string, ProjectRule>;
  for (const [name, value] of Object.entries(projects as Record<string, unknown>)) {
    const rule = value as { commands?: unknown; folders?: unknown };
    if (!rule || typeof rule !== 'object') return `${name}: not an object`;
    if (!Array.isArray(rule.commands)) return `${name}: "commands" is not a list`;
    const commands: string[][] = [];
    for (const entry of rule.commands) {
      const argv = typeof entry === 'string' ? [entry] : entry;
      if (!isStrings(argv) || !argv.length || !argv[0]) return `${name}: a command is not a list of strings`;
      if (argv[0].includes('/') && !isAbsolute(argv[0])) return `${name}: ${argv[0]} is neither a name nor absolute`;
      commands.push(argv);
    }
    if (rule.folders !== undefined) {
      if (!isStrings(rule.folders) || rule.folders.some(folder => !isAbsolute(folder)))
        return `${name}: "folders" must be absolute paths`;
    }
    out[name] = { commands, ...(rule.folders ? { folders: rule.folders } : {}) };
  }
  return { projects: out };
}

/** Read the allow-list. Missing: no limits. There but unreadable or malformed: broken (every run refused). */
export function loadAllowList(home: string = homedir()): AllowList {
  let text: string;
  try {
    text = readFileSync(allowPathOf(home), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'none' };
    return { state: 'broken', why: `cannot read it (${(error as NodeJS.ErrnoException).code ?? 'error'})` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { state: 'broken', why: 'not valid JSON' };
  }
  const parsed = parse(raw);
  return typeof parsed === 'string' ? { state: 'broken', why: parsed } : { state: 'on', ...parsed };
}

const real = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

const inside = (folder: string, path: string) =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/**
 * May this run go ahead? null when it may; otherwise the reason, said so the agent can tell Avi what to add.
 * `exe` is the resolved absolute program, `cwd` the absolute working folder.
 */
export function checkAllowed(
  list: AllowList,
  run: { project: string; exe: string; args: string[]; cwd: string; searchPath: string },
): string | null {
  if (list.state === 'none') return null;
  if (list.state === 'broken')
    return `the allow-list ~/.ava-keys/${ALLOW_FILE} is broken (${list.why}), so nothing runs until it is fixed`;
  const own = Object.hasOwn(list.projects, run.project);
  const rule = own ? list.projects[run.project] : Object.hasOwn(list.projects, '*') ? list.projects['*'] : undefined;
  if (!rule) return null;
  const where = own ? run.project : '"*"';
  const allowed = rule.commands.some(entry => {
    let program: string;
    try {
      program = resolveCommand(entry[0], run.searchPath);
    } catch {
      return false;
    }
    // The path itself, not where a symlink leads: programs that act on their own name (bunx -> bun) stay apart
    if (program !== run.exe) return false;
    return entry.slice(1).every((arg, i) => run.args[i] === arg);
  });
  if (!allowed)
    return `the allow-list for ${where} does not include this command; Avi can add it to ~/.ava-keys/${ALLOW_FILE}`;
  if (rule.folders) {
    const cwd = real(run.cwd);
    const ok =
      cwd !== null &&
      rule.folders.some(folder => {
        const base = real(folder);
        return base !== null && inside(base, cwd);
      });
    if (!ok) return `the allow-list for ${where} does not include the folder ${run.cwd}`;
  }
  return null;
}
