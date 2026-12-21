import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

/**
 * What runs later outside the MCP fence, found the deterministic way (#464): the jobs his LaunchAgents and his crontab
 * start (plists read with `plutil`, the crontab with `crontab -l`: plain code, never a model) and the tools in his own
 * bin folders. The fence then never writes these files (also when they do not exist yet), never replaces or makes the
 * folders above them, and never writes inside the folder a script runs from. A broken or odd entry is skipped, never
 * fatal, and everything is capped so the profile stays small.
 */

export interface LaunchJob {
  program?: string;
  args: string[];
  workingDirectory?: string;
  env?: Record<string, string>;
}

export interface RunsLater {
  // Files never written, replaced or removed (some may not exist yet: they may not be made either)
  files: string[];
  // Folders never written inside (a script's own folder, a project, a venv, an app bundle, a bin folder)
  folders: string[];
  // Folders that may not be renamed, replaced, removed or made (the folders above each of the above); new files
  // inside an existing one are fine
  parents: string[];
}

const MAX_PLISTS = 200;
const MAX_ARGS = 40;
const MAX_FILES = 400;
const MAX_FOLDERS = 150;
const MAX_BIN_ENTRIES = 500;
const MAX_CRON_LINES = 200;
const PLUTIL = '/usr/bin/plutil';
const CRONTAB = '/usr/bin/crontab';
// Folders in his home too wide to deny as a whole when a script sits right in them: only the script is denied there
const WIDE_HOME = [
  'Desktop',
  'Documents',
  'Downloads',
  'Library',
  'Library/Application Support',
  'Library/Caches',
  'Library/Preferences',
  'Movies',
  'Music',
  'Pictures',
  'Public',
  'Applications',
  '.config',
  '.local',
  '.local/share',
  '.local/state',
  '.cache',
];
// Places outside his home too wide to deny as a whole
const WIDE_SYSTEM =
  /^\/(private\/)?(tmp|var)(\/[^/]+)?$|^\/(Users|Volumes|Applications|Library|opt|usr|System)(\/[^/]+)?$/;
// Where tools he runs from his shell commonly live (on top of ~/.<name>/bin and the PATH Ava Brain sees)
const USER_BIN = [
  '.local/bin',
  'bin',
  '.bun/bin',
  '.deno/bin',
  '.cargo/bin',
  'go/bin',
  '.npm-global/bin',
  '.yarn/bin',
  '.volta/bin',
  'Library/pnpm',
  '.asdf/shims',
  '.pyenv/shims',
  '.rbenv/shims',
  '.nodenv/shims',
];

// Programs that run a script named in their arguments, so the script is what runs later
const INTERPRETER =
  /^(sh|bash|zsh|dash|ksh|mksh|csh|tcsh|fish|node|nodejs|deno|bun|tsx|ts-node|python[0-9.]*|pypy[0-9.]*|ruby|perl[0-9.]*|php[0-9.]*|lua[0-9.]*|tclsh[0-9.]*|Rscript|osascript|swift|java)$/;
const JS_RUNTIME = /^(node|nodejs|deno|bun|tsx|ts-node)$/;
// Programs that only start the next word as the program (`env X=1 node a.js`, `arch -arm64 bash b.sh`, `nohup …`)
const WRAPPER = /^(env|arch|nice|nohup|caffeinate|time|exec|command|taskpolicy)$/;
// Inline code (`sh -c "…"`, `node -e "…"`): the paths named in it run later
const INLINE_FLAG = /^-(c|e|-eval|-command|[a-z]*c)$/;
// An absolute path, one under his home or one relative to the folder the code moved to, inside inline code
const PATH_IN_CODE = /(?:\$\{HOME\}|\$HOME|~|\.{1,2})?\/[A-Za-z0-9._@+\-/]+/g;
// `cd <folder>` inside inline code: what follows runs from there
const CD_IN_CODE = /(?:^|[;&|(]\s*|\s)cd\s+(["']?)((?:\$\{HOME\}|\$HOME|~)?\/[^"';&|)\s]*)\1/g;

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

/** The plist as JSON through plutil; a plist JSON cannot hold (dates, data) falls back to the keys we use. */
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
    const json = (key: string) => {
      const out = pick(key, 'json');
      return out ? JSON.parse(out) : undefined;
    };
    return {
      Program: pick('Program', 'raw')?.trim(),
      ProgramArguments: json('ProgramArguments'),
      WorkingDirectory: pick('WorkingDirectory', 'raw')?.trim(),
      EnvironmentVariables: json('EnvironmentVariables'),
    };
  }
}

let crontabCache: { at: number; text: string } | undefined;

/** His crontab (`crontab -l`), remembered for a minute; none, or one that cannot be read, is empty. */
export function readCrontab(): string {
  if (crontabCache && Date.now() - crontabCache.at < 60_000) return crontabCache.text;
  let out = '';
  try {
    out = execFileSync(CRONTAB, ['-l'], {
      encoding: 'utf8',
      timeout: 2000,
      maxBuffer: 1 << 20,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // No crontab, or no crontab tool
  }
  crontabCache = { at: Date.now(), text: out };
  return out;
}

const text = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length < 4096 ? value : undefined;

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
        const args = Array.isArray(plist.ProgramArguments)
          ? plist.ProgramArguments.slice(0, MAX_ARGS).filter(
              (arg): arg is string => typeof arg === 'string' && arg.length < 8192,
            )
          : [];
        const env: Record<string, string> = {};
        const rawEnv = plist.EnvironmentVariables;
        if (rawEnv && typeof rawEnv === 'object' && !Array.isArray(rawEnv)) {
          for (const [key, value] of Object.entries(rawEnv as Record<string, unknown>).slice(0, 50)) {
            const val = text(value);
            if (val) env[key] = val;
          }
        }
        const job: LaunchJob = {
          program: text(plist.Program),
          args,
          workingDirectory: text(plist.WorkingDirectory),
          env,
        };
        if (job.program || job.args.length > 0) jobs.push(job);
      } catch {
        // A broken plist is skipped, never fatal
      }
    }
  }
  return jobs;
}

/**
 * The jobs in a crontab, each as `sh -c <command>` with the variables set above it. Comments, blank lines and odd
 * lines are skipped.
 */
export function cronJobs(crontab: string): LaunchJob[] {
  const env: Record<string, string> = {};
  const jobs: LaunchJob[] = [];
  for (const raw of crontab.split('\n').slice(0, MAX_CRON_LINES)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (assignment) {
      env[assignment[1]] = assignment[2].replace(/^(["'])(.*)\1$/, '$2');
      continue;
    }
    const schedule = line.startsWith('@') ? /^@\S+\s+/.exec(line) : /^(\S+\s+){5}/.exec(line);
    const command = schedule ? line.slice(schedule[0].length) : '';
    if (command) jobs.push({ program: '/bin/sh', args: ['/bin/sh', '-c', command], env: { ...env } });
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
const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** What follows `#!` on a file's first line, if it has one. */
function shebangOf(path: string): string | undefined {
  if (!isFile(path)) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const head = Buffer.alloc(256);
    const read = readSync(fd, head, 0, 256, 0);
    const first = head.toString('latin1', 0, read).split('\n')[0];
    return first.startsWith('#!') ? first.slice(2).trim() : undefined;
  } catch {
    return undefined;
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

/** Whether a folder is too wide to deny as a whole: only the files in it are denied then. */
export function tooWide(folder: string, home: string): boolean {
  if (folder === home || home.startsWith(`${folder}/`)) return true;
  if (folder.startsWith(`${home}/`)) return WIDE_HOME.some(name => folder === join(home, name));
  return folder.split('/').filter(Boolean).length < 3 || WIDE_SYSTEM.test(folder);
}

/**
 * The files, folders and bin folders the jobs run: each job's program and every path named in its arguments, its
 * inline code and its environment (PATH, NODE_PATH, PYTHONPATH, NODE_OPTIONS, BASH_ENV…), whether or not it exists yet.
 * For a script (an interpreter's first path, a program that starts with `#!`, a folder inline code moves to, an
 * interpreter's working folder) also the folder it runs from: for node, deno or bun the project around it (nearest
 * package.json with node_modules), and for any file its Python venv, its app bundle and the interpreter its `#!` names
 * in his home.
 */
export function runsLaterOf(
  jobs: readonly LaunchJob[],
  home: string,
): { files: string[]; folders: string[]; binDirs: string[] } {
  const files = new Set<string>();
  const folders = new Set<string>();
  const binDirs = new Set<string>();
  const expand = (path: string, cwd?: string) => {
    const withHome = path.replace(/^(\$\{HOME\}|\$HOME|~)(?=\/|$)/, home);
    if (isAbsolute(withHome)) return resolve(withHome);
    return cwd && isAbsolute(cwd) ? resolve(cwd, withHome) : undefined;
  };
  const addFolder = (folder: string) => {
    if (!tooWide(folder, home)) folders.add(folder);
  };
  // A file, also when it does not exist yet; its app bundle, its venv and the interpreter its #! names come along
  const addFile = (path: string) => {
    // Devices (/dev/null) are written by everything and run nothing
    if (path.startsWith('/dev/') || isDir(path)) return;
    files.add(path);
    const target = real(path);
    files.add(target);
    const bundle = /^(.*?\.app)(\/|$)/.exec(target);
    if (bundle) addFolder(bundle[1]);
    for (let up = dirname(target), steps = 0; steps < 4 && up !== dirname(up); up = dirname(up), steps++) {
      if (existsSync(join(up, 'pyvenv.cfg'))) {
        addFolder(up);
        break;
      }
    }
    const interpreter = shebangOf(target)?.split(/\s+/)[0];
    if (interpreter && isAbsolute(interpreter) && interpreter.startsWith(`${home}/`)) {
      files.add(interpreter);
      files.add(real(interpreter));
    }
  };
  const addScriptFolder = (script: string, js: boolean) => {
    let folder = dirname(real(script));
    if (js) {
      // A tool inside node_modules (next, tsx…) runs the project around that node_modules
      const nodeModules = folder.indexOf('/node_modules/');
      if (nodeModules > 0) folder = folder.slice(0, nodeModules);
      else if (folder.endsWith('/node_modules')) folder = dirname(folder);
      for (
        let up = folder, steps = 0;
        steps < 6 && up !== dirname(up) && !tooWide(up, home);
        up = dirname(up), steps++
      ) {
        if (existsSync(join(up, 'package.json')) && existsSync(join(up, 'node_modules'))) {
          folder = up;
          break;
        }
      }
    }
    if (isDir(folder)) addFolder(folder);
  };
  const addCode = (code: string, cwd?: string) => {
    let moved = cwd;
    for (const [, , dir] of code.matchAll(CD_IN_CODE)) {
      const path = expand(dir);
      if (path && isDir(path)) {
        addFolder(real(path));
        moved = path;
      }
    }
    for (const match of code.match(PATH_IN_CODE)?.slice(0, 30) ?? []) {
      const path = expand(match, moved);
      if (path) addFile(path);
    }
  };
  for (const job of jobs) {
    const argv = job.args.length > 0 ? job.args : job.program ? [job.program] : [];
    const program = job.program ?? argv[0];
    if (!program) continue;
    const cwd = job.workingDirectory ? expand(job.workingDirectory) : undefined;
    // What the environment makes run: PATH folders in his home, module paths, preloaded files
    const env = job.env ?? {};
    for (const dir of (env.PATH ?? '').split(':').slice(0, 30)) {
      const path = expand(dir);
      if (path?.startsWith(`${home}/`)) binDirs.add(path);
    }
    for (const key of ['NODE_PATH', 'PYTHONPATH', 'PERL5LIB', 'RUBYLIB']) {
      for (const dir of (env[key] ?? '').split(':').slice(0, 20)) {
        const path = dir ? expand(dir, cwd) : undefined;
        if (path) addFolder(path);
      }
    }
    for (const key of ['NODE_OPTIONS', 'BASH_ENV', 'ENV', 'PYTHONSTARTUP']) if (env[key]) addCode(env[key], cwd);
    let runtime = basename(program);
    const programPath = expand(program, cwd);
    if (programPath) {
      addFile(programPath);
      if (!INTERPRETER.test(runtime) && !WRAPPER.test(runtime) && shebangOf(programPath)) {
        addScriptFolder(programPath, false);
      }
    }
    // Interpreters load code from their working folder (`python -m pkg`, `node .`)
    if (cwd && INTERPRETER.test(runtime) && isDir(cwd)) addFolder(real(cwd));
    let scriptFound = false;
    for (let i = 1; i < argv.length; i++) {
      const arg = argv[i];
      if (WRAPPER.test(runtime)) {
        // A wrapper starts the next word that is not its own option or an assignment
        if (arg.startsWith('-') || arg.includes('=')) continue;
        runtime = basename(arg);
        const path = arg.includes('/') ? expand(arg, cwd) : undefined;
        if (path) addFile(path);
        if (cwd && INTERPRETER.test(runtime) && isDir(cwd)) addFolder(real(cwd));
        continue;
      }
      if (INLINE_FLAG.test(arg) && INTERPRETER.test(runtime) && i + 1 < argv.length) {
        addCode(argv[i + 1], cwd);
        i++;
        continue;
      }
      if (arg.startsWith('-')) continue;
      const path = expand(arg, cwd);
      if (!path) continue;
      addFile(path);
      if (!scriptFound && INTERPRETER.test(runtime)) {
        scriptFound = true;
        addScriptFolder(path, JS_RUNTIME.test(runtime));
      }
    }
  }
  return { files: [...files], folders: [...folders], binDirs: [...binDirs] };
}

/** The tools in a bin folder that are links: the file each one runs, also when it does not exist yet. */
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
    } catch {
      return [];
    }
    try {
      return [realpathSync.native(path)];
    } catch {
      try {
        return [resolve(folder, readlinkSync(path))];
      } catch {
        return [];
      }
    }
  });
}

/** His `~/.<name>/bin` folders (where installers put the tools they add to his PATH). */
function dotBinDirs(home: string): string[] {
  try {
    return readdirSync(home)
      .filter(name => name.startsWith('.'))
      .slice(0, 300)
      .map(name => join(home, name, 'bin'))
      .filter(isDir);
  } catch {
    return [];
  }
}

/** Folders above a path, nearest first, without the root. */
function parentsOf(path: string): string[] {
  const out: string[] = [];
  for (let up = dirname(path); up !== dirname(up); up = dirname(up)) out.push(up);
  return out;
}

/**
 * Everything the fence must not write so that nothing runs later outside it: his LaunchAgents' and crontab's jobs, his
 * own bin folders (and the files their links point to), and the folders above them. A folder that is his home, holds
 * his home, is near the top of the disk or is one of his home's big folders (Desktop, Documents, Library…) is never
 * denied as a whole: only the files in it.
 */
export function runsLaterPlaces(options: {
  home: string;
  launchAgentDirs: readonly string[];
  readPlist: (file: string) => unknown;
  crontab: string;
  // The PATH Ava Brain runs with; folders in his home on it are bin folders too
  path?: string;
}): RunsLater {
  const home = options.home;
  const jobs = runsLaterOf(
    [...readLaunchJobs(options.launchAgentDirs, options.readPlist), ...cronJobs(options.crontab)],
    home,
  );
  // A plist that is a link to a file elsewhere: that file may not be changed either
  const plistTargets = options.launchAgentDirs.flatMap(dir => {
    try {
      return readdirSync(dir)
        .filter(name => name.endsWith('.plist'))
        .slice(0, MAX_PLISTS)
        .map(name => real(join(dir, name)))
        .filter(file => !file.startsWith(`${real(dir)}/`));
    } catch {
      return [];
    }
  });
  const pathDirs = (options.path ?? '')
    .split(':')
    .filter(dir => isAbsolute(dir) && dir.startsWith(`${home}/`))
    .slice(0, 30);
  const binDirs = [
    ...new Set([...USER_BIN.map(dir => join(home, dir)), ...dotBinDirs(home), ...pathDirs, ...jobs.binDirs]),
  ]
    .map(real)
    .filter(dir => !tooWide(dir, home));
  const files = [...new Set([...jobs.files, ...plistTargets, ...binDirs.flatMap(linkedTools)])].slice(0, MAX_FILES);
  const folders = [...new Set([...binDirs, ...jobs.folders])].slice(0, MAX_FOLDERS);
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
