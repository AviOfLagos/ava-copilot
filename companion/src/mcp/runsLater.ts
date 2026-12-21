import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

/**
 * What runs later outside the MCP fence, found the deterministic way (#464): the jobs his LaunchAgents start, read from
 * their plists with `plutil` (plain code, never a model), and the tools in his own bin folders. The fence then never
 * writes these files, never replaces the folders above them, and never writes inside the folder a script runs from.
 * A broken or odd plist is skipped, never fatal, and everything is capped so the profile stays small.
 */

export interface LaunchJob {
  program?: string;
  args: string[];
  workingDirectory?: string;
}

export interface RunsLater {
  // Files never written, replaced or removed
  files: string[];
  // Folders never written inside (a script's own folder, a bin folder)
  folders: string[];
  // Folders that may not be renamed, replaced or removed (the folders above each of the above); new files inside are fine
  parents: string[];
}

const MAX_PLISTS = 200;
const MAX_ARGS = 40;
const MAX_FILES = 300;
const MAX_FOLDERS = 100;
const MAX_BIN_ENTRIES = 500;
const PLUTIL = '/usr/bin/plutil';
// Folders in his home too wide to deny as a whole when a script sits right in them: only the script is denied there
const WIDE_HOME = [
  'Desktop',
  'Documents',
  'Downloads',
  'Library',
  'Movies',
  'Music',
  'Pictures',
  'Public',
  'Applications',
  '.config',
  '.local',
  '.cache',
];

// Programs that run a script named in their arguments, so the script is what runs later
const INTERPRETER =
  /^(sh|bash|zsh|dash|ksh|mksh|csh|tcsh|fish|env|node|nodejs|deno|bun|tsx|ts-node|python[0-9.]*|pypy[0-9.]*|ruby|perl[0-9.]*|php[0-9.]*|lua[0-9.]*|tclsh[0-9.]*|Rscript|osascript|swift|java)$/;
const JS_RUNTIME = /^(node|nodejs|deno|bun|tsx|ts-node)$/;
// Inline code (`sh -c "…"`, `node -e "…"`): the paths named in it run later
const INLINE_FLAG = /^-(c|e|-eval|-command|[a-z]*c)$/;
// An absolute path, or one under his home, inside inline code
const PATH_IN_CODE = /(?:\$\{HOME\}|\$HOME|~)?\/[A-Za-z0-9._@+\-/]+/g;

const plistCache = new Map<string, unknown>();

/**
 * readPlistWithPlutil, remembered per file while its size and time are the same, since every server start builds a
 * profile: a plist that changes is read again.
 */
export function readPlistCached(file: string): unknown {
  const stat = statSync(file);
  const key = `${file}\0${stat.mtimeMs}\0${stat.size}`;
  if (plistCache.has(key)) return plistCache.get(key);
  const value = readPlistWithPlutil(file);
  if (plistCache.size >= 1000) plistCache.clear();
  plistCache.set(key, value);
  return value;
}

/** The plist as JSON through plutil; a plist JSON cannot hold (dates, data) falls back to the three keys we use. */
export function readPlistWithPlutil(file: string): unknown {
  const run = (args: string[]) =>
    execFileSync(PLUTIL, args, {
      encoding: 'utf8',
      timeout: 2000,
      maxBuffer: 1 << 20,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  try {
    return JSON.parse(run(['-convert', 'json', '-o', '-', '--', file]));
  } catch {
    const pick = (key: string, format: string) => {
      try {
        return run(['-extract', key, format, '-o', '-', '--', file]);
      } catch {
        return undefined;
      }
    };
    const programArguments = pick('ProgramArguments', 'json');
    return {
      Program: pick('Program', 'raw')?.trim(),
      ProgramArguments: programArguments ? JSON.parse(programArguments) : undefined,
      WorkingDirectory: pick('WorkingDirectory', 'raw')?.trim(),
    };
  }
}

/** The job each plist in these folders starts; unreadable or odd ones are left out. */
export function readLaunchJobs(dirs: readonly string[], readPlist: (file: string) => unknown): LaunchJob[] {
  const jobs: LaunchJob[] = [];
  let read = 0;
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir).filter(name => name.endsWith('.plist'));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      if (read++ >= MAX_PLISTS) return jobs;
      try {
        const raw = readPlist(join(dir, name));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const plist = raw as Record<string, unknown>;
        const text = (value: unknown) =>
          typeof value === 'string' && value.length > 0 && value.length < 4096 ? value : undefined;
        const args = Array.isArray(plist.ProgramArguments)
          ? plist.ProgramArguments.slice(0, MAX_ARGS).filter(
              (arg): arg is string => typeof arg === 'string' && arg.length < 8192,
            )
          : [];
        const job: LaunchJob = { program: text(plist.Program), args, workingDirectory: text(plist.WorkingDirectory) };
        if (job.program || job.args.length > 0) jobs.push(job);
      } catch {
        // A broken plist is skipped, never fatal
      }
    }
  }
  return jobs;
}

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Whether a file starts with `#!`, so the program is really a script. */
function hasShebang(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const head = Buffer.alloc(2);
    return readSync(fd, head, 0, 2, 0) === 2 && head.toString('latin1') === '#!';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

/**
 * The files and folders his LaunchAgents' jobs run, as `runsLaterOf` gives them: each job's program and every file named
 * in its arguments, and for a script (an interpreter's first file, or a program that starts with `#!`) the folder it
 * runs from. For a JavaScript runtime that folder is the project around the script (the nearest package.json), since
 * its node_modules run too.
 */
export function runsLaterOf(jobs: readonly LaunchJob[], home: string): { files: string[]; folders: string[] } {
  const files = new Set<string>();
  const folders = new Set<string>();
  const expand = (path: string, cwd?: string) => {
    const withHome = path.replace(/^(\$\{HOME\}|\$HOME|~)(?=\/)/, home);
    if (isAbsolute(withHome)) return resolve(withHome);
    return cwd && isAbsolute(cwd) ? resolve(cwd, withHome) : undefined;
  };
  const addFile = (path: string) => {
    files.add(path);
    files.add(real(path));
  };
  const addScriptFolder = (script: string, js: boolean) => {
    let folder = dirname(real(script));
    if (js) {
      // A tool inside node_modules (next, tsx…) runs the project around that node_modules
      const nodeModules = folder.indexOf('/node_modules/');
      if (nodeModules > 0) folder = folder.slice(0, nodeModules);
      else if (folder.endsWith('/node_modules')) folder = dirname(folder);
      for (let up = folder, steps = 0; steps < 6 && up !== dirname(up); up = dirname(up), steps++) {
        if (existsSync(join(up, 'package.json'))) {
          folder = up;
          break;
        }
        if (up === home) break;
      }
    }
    folders.add(folder);
  };
  for (const job of jobs) {
    const argv = job.args.length > 0 ? job.args : job.program ? [job.program] : [];
    const program = job.program ?? argv[0];
    if (!program) continue;
    const programPath = expand(program, job.workingDirectory);
    let runtime = basename(program);
    if (programPath && isFile(programPath)) {
      addFile(programPath);
      if (hasShebang(programPath) && !INTERPRETER.test(runtime)) addScriptFolder(programPath, false);
    }
    let scriptFound = false;
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      // `env VAR=x node script.js`: the runtime is the first word after env's own
      if (runtime === 'env' && !arg.startsWith('-') && !arg.includes('=')) {
        runtime = basename(arg);
        continue;
      }
      if (INLINE_FLAG.test(arg) && INTERPRETER.test(runtime) && i + 1 < argv.length) {
        for (const match of argv[i + 1].match(PATH_IN_CODE)?.slice(0, 20) ?? []) {
          const path = expand(match);
          if (path && isFile(path)) addFile(path);
        }
        i++;
        continue;
      }
      if (arg.startsWith('-')) continue;
      const path = expand(arg, job.workingDirectory);
      if (!path || !isFile(path)) continue;
      addFile(path);
      if (!scriptFound && INTERPRETER.test(runtime)) {
        scriptFound = true;
        addScriptFolder(path, JS_RUNTIME.test(runtime));
      }
    }
  }
  return { files: [...files], folders: [...folders] };
}

/** The tools in a bin folder that are links to somewhere else: the file each one runs. */
function linkedTools(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder).slice(0, MAX_BIN_ENTRIES);
  } catch {
    return [];
  }
  return names.flatMap(name => {
    const path = join(folder, name);
    try {
      if (!lstatSync(path).isSymbolicLink()) return [];
      const target = realpathSync.native(path);
      return isFile(target) ? [target] : [];
    } catch {
      return [];
    }
  });
}

/** Folders above a path, nearest first, without the root. */
function parentsOf(path: string): string[] {
  const out: string[] = [];
  for (let up = dirname(path); up !== dirname(up); up = dirname(up)) out.push(up);
  return out;
}

/**
 * Everything the fence must not write so that nothing runs later outside it: his LaunchAgents' jobs, his own bin folders
 * (and the files their links point to), and the folders above them. A folder that is his home, holds his home, is a
 * top-level folder or is one of his home's big folders (Desktop, Documents, Library…) is never denied as a whole: only
 * the files in it.
 */
export function runsLaterPlaces(options: {
  home: string;
  launchAgentDirs: readonly string[];
  binDirs: readonly string[];
  readPlist: (file: string) => unknown;
}): RunsLater {
  const home = options.home;
  const jobs = runsLaterOf(readLaunchJobs(options.launchAgentDirs, options.readPlist), home);
  const tooWide = (folder: string) =>
    folder === home ||
    home.startsWith(`${folder}/`) ||
    folder.split('/').filter(Boolean).length < 2 ||
    WIDE_HOME.some(name => folder === join(home, name));
  const binDirs = options.binDirs.map(dir => real(dir));
  const files = [...new Set([...jobs.files, ...binDirs.flatMap(linkedTools)])].slice(0, MAX_FILES);
  const folders = [...new Set([...binDirs, ...jobs.folders])].filter(folder => !tooWide(folder)).slice(0, MAX_FOLDERS);
  const parents = new Set<string>();
  for (const path of [...files, ...folders]) for (const parent of parentsOf(path)) parents.add(parent);
  // A file in a folder denied as a whole needs no line of its own
  const inFolder = (path: string) => folders.some(folder => path === folder || path.startsWith(`${folder}/`));
  return {
    files: files.filter(file => !inFolder(file)),
    folders,
    parents: [...parents].filter(parent => !inFolder(parent)),
  };
}
