/**
 * Register the Ava Keys MCP server with Cursor, Codex and Windsurf by editing their config files, and take it
 * out again. Idempotent; only the `ava-keys` entry is touched; the first edit of a file is backed up; a manifest
 * (~/.ava-keys/registrations.json) lets `keys uninstall` put each file back byte-for-byte when nothing else has
 * changed it since, and remove just our entry when something has.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { MCP_NAME, sha256 } from './install';

export type AgentKind = 'json' | 'toml';
export interface AgentTarget {
  id: 'cursor' | 'codex' | 'windsurf';
  label: string;
  /** The folder that says the tool is installed; we never create it. */
  dir: string;
  file: string;
  kind: AgentKind;
}

export const agentTargets = (home: string = homedir()): AgentTarget[] => [
  {
    id: 'cursor',
    label: 'Cursor',
    dir: join(home, '.cursor'),
    file: join(home, '.cursor', 'mcp.json'),
    kind: 'json',
  },
  {
    id: 'codex',
    label: 'Codex',
    dir: join(home, '.codex'),
    file: join(home, '.codex', 'config.toml'),
    kind: 'toml',
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    dir: join(home, '.codeium', 'windsurf'),
    file: join(home, '.codeium', 'windsurf', 'mcp_config.json'),
    kind: 'json',
  },
];

interface Record1 {
  /** The file did not exist before we wrote it. */
  created: boolean;
  /** Hash of the file as we left it. */
  writtenSha: string;
  backup: string | null;
}
type Manifest = Record<string, Record1>;

const manifestPath = (home: string) => join(home, '.ava-keys', 'registrations.json');
const backupDir = (home: string) => join(home, '.ava-keys', 'backups');

function readManifest(home: string): Manifest {
  try {
    const raw = JSON.parse(readFileSync(manifestPath(home), 'utf8')) as Manifest;
    const out: Manifest = {};
    const targets = new Set(agentTargets(home).map(t => t.file));
    for (const [file, r] of Object.entries(raw)) {
      // The manifest is on disk and could be edited: trust only known files and backups inside our folder
      const backupOk =
        r.backup === null ||
        (typeof r.backup === 'string' && r.backup.startsWith(backupDir(home) + '/') && !r.backup.includes('..'));
      if (targets.has(file) && typeof r.created === 'boolean' && typeof r.writtenSha === 'string' && backupOk)
        out[file] = r;
    }
    return out;
  } catch {
    return {};
  }
}
function writeManifest(home: string, manifest: Manifest): void {
  const path = manifestPath(home);
  if (Object.keys(manifest).length === 0) return void rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
}

// ---- JSON (Cursor, Windsurf): { "mcpServers": { "ava-keys": { command, args } } }

function indentOf(text: string): string | number {
  const m = /\n([ \t]+)"/.exec(text);
  return m ? m[1] : 2;
}

function jsonWith(text: string | null, command: string[]): string {
  const doc = text && text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new Error('not a JSON object');
  const servers = (doc.mcpServers ?? {}) as Record<string, unknown>;
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers))
    throw new Error('mcpServers is not an object');
  servers[MCP_NAME] = { command: command[0], args: command.slice(1) };
  doc.mcpServers = servers;
  return JSON.stringify(doc, null, text ? indentOf(text) : 2) + (text && !text.endsWith('\n') ? '' : '\n');
}

function jsonWithout(text: string): string {
  const doc = JSON.parse(text) as { mcpServers?: Record<string, unknown> };
  if (doc.mcpServers) delete doc.mcpServers[MCP_NAME];
  return JSON.stringify(doc, null, indentOf(text)) + (text.endsWith('\n') ? '\n' : '');
}

// ---- TOML (Codex): a marked block appended to the file

const BEGIN = '# >>> ava-keys (added by `ava-brain keys install`; `keys uninstall` removes it)';
const END = '# <<< ava-keys';
const BLOCK_RE = new RegExp(`(?:^|\\n)${esc(BEGIN)}\\n(?:(?!# >>> ava-keys)[\\s\\S])*?^${esc(END)}\\n?`, 'm');
function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
const tomlString = (s: string) => JSON.stringify(s);

function tomlBlock(command: string[]): string {
  return [
    BEGIN,
    `[mcp_servers.${MCP_NAME}]`,
    `command = ${tomlString(command[0])}`,
    `args = [${command.slice(1).map(tomlString).join(', ')}]`,
    END,
    '',
  ].join('\n');
}

function tomlWith(text: string | null, command: string[]): string {
  const base = text ?? '';
  const rest = base.replace(BLOCK_RE, '');
  if (
    new RegExp(`^\\s*\\[mcp_servers\\."?${MCP_NAME}"?[\\].]|^\\s*"?${MCP_NAME}"?\\s*=|^\\s*mcp_servers\\s*=`, 'm').test(
      rest,
    )
  )
    throw new Error(`${MCP_NAME} is already set up by hand in this file`);
  const without = base.replace(BLOCK_RE, '');
  const sep = without === '' ? '' : without.endsWith('\n') ? '\n' : '\n\n';
  return without + sep + tomlBlock(command);
}

function tomlWithout(text: string): string {
  return text.replace(BLOCK_RE, '');
}

// ---- install / uninstall

export interface AgentResult {
  id: AgentTarget['id'];
  message: string;
  /** False when something of ours is still registered there. */
  ok: boolean;
}

function backup(home: string, target: AgentTarget, text: string): string {
  const dir = backupDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${target.id}-${Date.now()}.bak`);
  writeFileSync(path, text, { mode: 0o600 });
  return path;
}

export function registerAgents(opts: { command: string[]; home?: string }): AgentResult[] {
  const home = opts.home ?? homedir();
  const manifest = readManifest(home);
  const out: AgentResult[] = [];
  for (const target of agentTargets(home)) {
    if (!existsSync(target.dir)) {
      out.push({ id: target.id, ok: true, message: `${target.label}: not found, skipped` });
      continue;
    }
    try {
      const before = existsSync(target.file) ? readFileSync(target.file, 'utf8') : null;
      const prior = manifest[target.file];
      if (!prior && before !== null && (target.kind === 'json' ? jsonHas(before) : /ava-keys/.test(before)))
        throw new Error(`${MCP_NAME} is already set up by hand in this file`);
      const after = target.kind === 'json' ? jsonWith(before, opts.command) : tomlWith(before, opts.command);
      if (after === before) {
        out.push({ id: target.id, ok: true, message: `${target.label}: already registered` });
        continue;
      }
      // Keep the very first backup: a later re-install must not replace the true original
      const kept = prior ?? {
        created: before === null,
        writtenSha: '',
        backup: before === null ? null : backup(home, target, before),
      };
      writeFileSync(target.file, after, before === null ? { mode: 0o600 } : undefined);
      // Only a file still exactly as we left it can be restored whole; once the user has edited it, uninstall
      // removes just our entry
      if (prior && before !== null && sha256(before) !== prior.writtenSha) {
        if (prior.backup) rmSync(prior.backup, { force: true });
        manifest[target.file] = { created: false, writtenSha: '', backup: null };
      } else manifest[target.file] = { ...kept, writtenSha: sha256(after) };
      writeManifest(home, manifest);
      out.push({
        id: target.id,
        ok: true,
        message: `${target.label}: ${before === null ? 'created' : 'added'} the ${MCP_NAME} MCP server in ${target.file}${kept.backup ? ` (backup ${kept.backup})` : ''}`,
      });
    } catch (error) {
      out.push({
        id: target.id,
        ok: false,
        message: `${target.label}: left alone, ${target.file} could not be edited (${(error as Error).message})`,
      });
    }
  }
  return out;
}

export function unregisterAgents(opts: { home?: string } = {}): AgentResult[] {
  const home = opts.home ?? homedir();
  const manifest = readManifest(home);
  const out: AgentResult[] = [];
  for (const target of agentTargets(home)) {
    try {
      if (!existsSync(target.file)) {
        delete manifest[target.file];
        continue;
      }
      const text = readFileSync(target.file, 'utf8');
      const record = manifest[target.file];
      const ours = target.kind === 'json' ? jsonHas(text) : BLOCK_RE.test(text);
      if (!record) {
        if (ours || /ava-keys/.test(text))
          out.push({
            id: target.id,
            ok: false,
            message: `${target.label}: ${MCP_NAME} in ${target.file} was not added by keys install, left alone`,
          });
        continue;
      }
      if (!ours) {
        if (record.backup) rmSync(record.backup, { force: true });
        delete manifest[target.file];
        continue;
      }
      if (record && sha256(text) === record.writtenSha) {
        // Nothing else has touched it: put it back exactly as it was
        if (record.created) rmSync(target.file);
        else if (record.backup && existsSync(record.backup)) copyFileSync(record.backup, target.file);
        else writeFileSync(target.file, target.kind === 'json' ? jsonWithout(text) : tomlWithout(text));
      } else {
        writeFileSync(target.file, target.kind === 'json' ? jsonWithout(text) : tomlWithout(text));
      }
      if (record?.backup) rmSync(record.backup, { force: true });
      delete manifest[target.file];
      out.push({
        id: target.id,
        ok: true,
        message: `${target.label}: removed the ${MCP_NAME} MCP server from ${target.file}`,
      });
    } catch (error) {
      out.push({
        id: target.id,
        ok: false,
        message: `${target.label}: could not edit ${target.file} (${(error as Error).message})`,
      });
    }
  }
  writeManifest(home, manifest);
  return out;
}

function jsonHas(text: string): boolean {
  try {
    const doc = JSON.parse(text) as { mcpServers?: Record<string, unknown> };
    return !!doc.mcpServers && MCP_NAME in doc.mcpServers;
  } catch {
    return false;
  }
}
