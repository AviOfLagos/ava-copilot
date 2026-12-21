import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentTargets, registerAgents, unregisterAgents } from '../keys/agents';
import { ensureMasker, removeMasker } from '../keys/install';
import { tempDir } from './helpers';

const COMMAND = ['/opt/node', '/opt/pkg/dist/nex-brain.mjs', 'keys-mcp'];

describe('keys install / uninstall for Cursor, Codex and Windsurf', () => {
  let dir: ReturnType<typeof tempDir>;
  let home: string;
  beforeEach(() => {
    dir = tempDir();
    home = dir.path;
  });
  afterEach(() => dir.remove());

  const [cursor, codex, windsurf] = agentTargets('/h');
  const paths = () => agentTargets(home);
  const seed = (content: Record<string, string>) => {
    for (const t of paths()) {
      mkdirSync(t.dir, { recursive: true });
      if (content[t.id] !== undefined) writeFileSync(t.file, content[t.id]);
    }
  };

  it('knows where each tool keeps its config', () => {
    expect(cursor.file).toBe('/h/.cursor/mcp.json');
    expect(codex.file).toBe('/h/.codex/config.toml');
    expect(windsurf.file).toBe('/h/.codeium/windsurf/mcp_config.json');
  });

  it('skips tools that are not installed and creates nothing', () => {
    const out = registerAgents({ command: COMMAND, home });
    expect(out.map(r => r.message).every(m => m.includes('not found'))).toBe(true);
    expect(existsSync(join(home, '.cursor'))).toBe(false);
  });

  it('install then uninstall leaves every config byte-identical', () => {
    const original = {
      cursor: '{\n    "mcpServers": {\n        "other": { "command": "x", "args": ["1"] }\n    }\n}\n',
      codex: 'model = "o3"\n\n[mcp_servers.other]\ncommand = "y"\n',
      windsurf: '{"mcpServers":{"other":{"command":"z"}},"extra":1}',
    };
    seed(original);
    registerAgents({ command: COMMAND, home });
    for (const t of paths()) expect(readFileSync(t.file, 'utf8')).toContain('ava-keys');
    expect(readFileSync(paths()[0].file, 'utf8')).toContain('"other"');
    unregisterAgents({ home });
    for (const t of paths()) expect(readFileSync(t.file, 'utf8')).toBe(original[t.id]);
    expect(existsSync(join(home, '.ava-keys', 'registrations.json'))).toBe(false);
  });

  it('is idempotent: a second install changes nothing and keeps the first backup', () => {
    seed({ cursor: '{}\n', codex: 'a = 1\n' });
    registerAgents({ command: COMMAND, home });
    const once = paths().map(t => (existsSync(t.file) ? readFileSync(t.file, 'utf8') : null));
    const second = registerAgents({ command: COMMAND, home });
    expect(second.filter(r => r.message.includes('already registered')).length).toBe(3);
    expect(paths().map(t => (existsSync(t.file) ? readFileSync(t.file, 'utf8') : null))).toEqual(once);
    expect(readdirSync(join(home, '.ava-keys', 'backups')).length).toBe(2);
  });

  it('removes a file it created, and the folder stays', () => {
    seed({});
    registerAgents({ command: COMMAND, home });
    expect(existsSync(cursorFile())).toBe(true);
    unregisterAgents({ home });
    expect(existsSync(cursorFile())).toBe(false);
    expect(existsSync(join(home, '.cursor'))).toBe(true);
  });
  const cursorFile = () => agentTargets(home)[0].file;

  it('removes only its entry when the user edited the file after install', () => {
    seed({ cursor: '{"mcpServers":{"a":{"command":"a"}}}\n', codex: 'a = 1\n' });
    registerAgents({ command: COMMAND, home });
    const [c, x] = paths();
    writeFileSync(c.file, readFileSync(c.file, 'utf8').replace('"a"', '"a2"'));
    writeFileSync(x.file, readFileSync(x.file, 'utf8') + 'b = 2\n');
    unregisterAgents({ home });
    const cj = JSON.parse(readFileSync(c.file, 'utf8'));
    expect(Object.keys(cj.mcpServers)).toEqual(['a2']);
    const toml = readFileSync(x.file, 'utf8');
    expect(toml).not.toContain('ava-keys');
    expect(toml).toContain('b = 2');
  });

  it('updates a stale entry in place', () => {
    seed({ cursor: '{}' });
    registerAgents({ command: COMMAND, home });
    registerAgents({ command: ['/opt/node2', ...COMMAND.slice(1)], home });
    expect(readFileSync(cursorFile(), 'utf8')).toContain('/opt/node2');
    expect(readFileSync(cursorFile(), 'utf8')).not.toContain('"/opt/node"');
  });

  it('leaves a file it cannot parse untouched', () => {
    seed({ cursor: '{ not json' });
    const out = registerAgents({ command: COMMAND, home });
    expect(out[0].message).toContain('left alone');
    expect(readFileSync(cursorFile(), 'utf8')).toBe('{ not json');
  });

  it('removes the masker', () => {
    const pkg = join(home, 'pkg', 'dist');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'ava-keys-mask.mjs'), 'x\n');
    ensureMasker({ packageDir: join(home, 'pkg'), nodePath: '/opt/node', home });
    expect(removeMasker(home)).toContain('removed');
    expect(existsSync(join(home, '.ava-keys', 'mask'))).toBe(false);
    expect(removeMasker(home)).toContain('not installed');
  });
});

describe('keys agents: edits after install', () => {
  it('re-install after a user edit keeps the user edit on uninstall', () => {
    const dir = tempDir();
    const home = dir.path;
    const t = agentTargets(home)[0];
    mkdirSync(t.dir, { recursive: true });
    registerAgents({ command: COMMAND, home });
    writeFileSync(t.file, readFileSync(t.file, 'utf8').replace('{', '{"mine":1,'));
    registerAgents({ command: ['/opt/node2', ...COMMAND.slice(1)], home });
    unregisterAgents({ home });
    expect(JSON.parse(readFileSync(t.file, 'utf8'))).toEqual({ mine: 1, mcpServers: {} });
    dir.remove();
  });

  it('never overwrites or removes a hand-made ava-keys entry', () => {
    const dir = tempDir();
    const home = dir.path;
    const t = agentTargets(home)[0];
    mkdirSync(t.dir, { recursive: true });
    const mine = '{"mcpServers":{"ava-keys":{"command":"mine"}}}';
    writeFileSync(t.file, mine);
    expect(registerAgents({ command: COMMAND, home })[0].ok).toBe(false);
    expect(unregisterAgents({ home })[0].ok).toBe(false);
    expect(readFileSync(t.file, 'utf8')).toBe(mine);
    dir.remove();
  });

  it('refuses Codex files with an inline or dotted ava-keys', () => {
    const dir = tempDir();
    const home = dir.path;
    const t = agentTargets(home)[1];
    mkdirSync(t.dir, { recursive: true });
    writeFileSync(t.file, '[mcp_servers]\nava-keys = { command = "x" }\n');
    expect(registerAgents({ command: COMMAND, home })[1].ok).toBe(false);
    dir.remove();
  });
});
