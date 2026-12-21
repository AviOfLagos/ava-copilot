/**
 * What Ava Keys keeps about its own use, in ~/.ava-keys (#61): the agents that called it, the ones Avi switched off,
 * and an activity log. Names only, never a secret value, a command's output or an argument.
 *
 * The Keys MCP process (one per agent session) and Ava Brain both use these files, so each file has one writer:
 * - agents-seen.json and activity.jsonl: the Keys process
 * - agents-off.json: Ava Brain, from his click in the app's Keys view
 * An agent that is off is refused before any tool runs.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { KeysActivity, KeysAgent } from '@protocol';

export const keysDirOf = (home: string = homedir()) => join(home, '.ava-keys');
const SEEN_FILE = 'agents-seen.json';
const OFF_FILE = 'agents-off.json';
const LOG_FILE = 'activity.jsonl';
const LOG_MAX_BYTES = 512 * 1024;
const LOG_KEEP_LINES = 500;
const AGENTS_MAX = 50;

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
}

function ensureDir(home: string): string {
  const dir = keysDirOf(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

// launchers: the programs that started this agent's Ava Keys process (its parent), as macOS reports them (#60)
type Seen = Record<string, { firstSeen: number; lastSeen: number; launchers?: string[] }>;
const LAUNCHERS_MAX = 8;

const seenOf = (home: string): Seen => {
  const raw = readJson<unknown>(join(keysDirOf(home), SEEN_FILE), {});
  if (!raw || typeof raw !== 'object') return {};
  const seen: Seen = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = value as { firstSeen?: unknown; lastSeen?: unknown; launchers?: unknown };
    if (typeof entry?.firstSeen === 'number' && typeof entry.lastSeen === 'number') {
      seen[name] = {
        firstSeen: entry.firstSeen,
        lastSeen: entry.lastSeen,
        ...(Array.isArray(entry.launchers)
          ? { launchers: entry.launchers.filter((item): item is string => typeof item === 'string' && !!item) }
          : {}),
      };
    }
  }
  return seen;
};

// The off list; null when the file is there but cannot be read as one (then every agent counts as off)
const offOrNull = (home: string): string[] | null => {
  let text: string;
  try {
    text = readFileSync(join(keysDirOf(home), OFF_FILE), 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
  try {
    const raw: unknown = JSON.parse(text);
    return Array.isArray(raw) && raw.every(name => typeof name === 'string') ? raw : null;
  } catch {
    return null;
  }
};
const offOf = (home: string): string[] => offOrNull(home) ?? [];

/**
 * The Keys process: an agent called a tool. Kept to the most recent AGENTS_MAX, never dropping one that is off (its
 * launcher is what stops it coming back under another name).
 */
export function seeAgent(home: string, name: string, now: number, launcher?: string): void {
  const dir = ensureDir(home);
  const seen = seenOf(home);
  const before = seen[name];
  const off = new Set(offOf(home));
  // Launchers are only added, never replaced, and an off agent's are frozen at his click: a call from somewhere else
  // can neither move its record (a rename would then pass) nor widen it (other programs would be locked out)
  const launchers = [...(before?.launchers ?? [])];
  // The first ones are kept: a flood of new launchers can never push out the one his click was about
  if (launcher && !off.has(name) && !launchers.includes(launcher) && launchers.length < LAUNCHERS_MAX)
    launchers.push(launcher);
  seen[name] = {
    firstSeen: before?.firstSeen ?? now,
    lastSeen: now,
    ...(launchers.length ? { launchers } : {}),
  };
  const kept = Object.entries(seen)
    .sort((a, b) => Number(off.has(b[0])) - Number(off.has(a[0])) || b[1].lastSeen - a[1].lastSeen)
    .slice(0, AGENTS_MAX);
  writeJson(join(dir, SEEN_FILE), Object.fromEntries(kept));
}

/**
 * Whether Avi switched this agent off. Read on every call, so his click counts at once. A list that is there but
 * cannot be read refuses every agent: a broken file never switches them all on.
 *
 * The name is the agent's own claim (its MCP client name), so it is not the only key: an agent is also off when it was
 * started by the same program (`launcher`) as an agent he switched off, so renaming itself does not get it past his
 * switch (#60). Agents that share a launcher go off together; that errs on the side of his click.
 */
export function isAgentOff(home: string, name: string, launcher?: string): boolean {
  const off = offOrNull(home);
  if (!off) return true;
  if (off.includes(name)) return true;
  if (!launcher) return false;
  const seen = seenOf(home);
  return off.some(item => seen[item]?.launchers?.includes(launcher) ?? false);
}

/** Ava Brain, on his click: an agent off (refused everything) or on again. */
export function setAgentOff(home: string, name: string, off: boolean): void {
  const dir = ensureDir(home);
  const current = offOf(home).filter(item => item !== name);
  writeJson(join(dir, OFF_FILE), off ? [...current, name] : current);
}

/** Every agent seen, and any switched off before it was seen again, newest first. */
export function listAgents(home: string): KeysAgent[] {
  const seen = seenOf(home);
  const off = new Set(offOf(home));
  const names = new Set([...Object.keys(seen), ...off]);
  return [...names]
    .map(name => ({
      name,
      firstSeen: seen[name]?.firstSeen ?? 0,
      lastSeen: seen[name]?.lastSeen ?? 0,
      off: off.has(name),
    }))
    .sort((a, b) => b.lastSeen - a.lastSeen);
}

export interface KeysLogEntry {
  at: number;
  agent: string;
  tool: string;
  outcome: string;
  // The purpose given, or a project/env: never a value or a command line
  what: string;
  names?: string[];
}

const clean = (text: string, max: number) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, max);

/** The Keys process: one line per tool call. Trimmed to the newest lines when it grows past LOG_MAX_BYTES. */
export function logActivity(home: string, entry: KeysLogEntry): void {
  const path = join(ensureDir(home), LOG_FILE);
  const line = {
    at: entry.at,
    agent: clean(entry.agent, 24),
    tool: clean(entry.tool, 40),
    outcome: clean(entry.outcome, 40),
    what: clean(entry.what, 200),
    names: (entry.names ?? []).slice(0, 30).map(name => clean(name, 80)),
  };
  appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  try {
    if (statSync(path).size > LOG_MAX_BYTES) {
      const lines = readFileSync(path, 'utf8').trim().split('\n').slice(-LOG_KEEP_LINES);
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${lines.join('\n')}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    }
  } catch {
    // A log that cannot be trimmed is still a log
  }
}

/** The newest `limit` entries of Ava Keys' own log. */
export function readActivity(home: string, limit: number): KeysActivity[] {
  let text = '';
  try {
    text = readFileSync(join(keysDirOf(home), LOG_FILE), 'utf8');
  } catch {
    return [];
  }
  return text
    .trim()
    .split('\n')
    .slice(-limit)
    .flatMap(line => {
      try {
        const entry = JSON.parse(line) as Partial<KeysLogEntry>;
        if (typeof entry.at !== 'number') return [];
        return [
          {
            at: entry.at,
            source: 'keys' as const,
            agent: typeof entry.agent === 'string' ? entry.agent : null,
            action: String(entry.tool ?? ''),
            outcome: String(entry.outcome ?? ''),
            what: String(entry.what ?? ''),
            names: Array.isArray(entry.names) ? entry.names.filter(name => typeof name === 'string') : [],
          },
        ];
      } catch {
        return [];
      }
    })
    .reverse();
}

/**
 * offboard's own log (`offboard vault log`): "2026-11-20T12:43:20.976Z  run  ok  project/env  [A, B]  mask". Names
 * only; lines that do not read so are left out.
 */
export function parseVaultLog(text: string): KeysActivity[] {
  return text.split('\n').flatMap(line => {
    const match = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+\[([^\]]*)\]\s*(.*)$/.exec(line.trim());
    if (!match) return [];
    const at = Date.parse(match[1]);
    if (Number.isNaN(at)) return [];
    return [
      {
        at,
        source: 'vault' as const,
        agent: null,
        action: match[2].slice(0, 20),
        outcome: match[3].slice(0, 20),
        what: match[4].slice(0, 80),
        names: match[5]
          .split(',')
          .map(name => name.trim())
          .filter(Boolean)
          .slice(0, 30),
      },
    ];
  });
}
