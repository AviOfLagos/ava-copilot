import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toolListReplySchema } from '@protocol';
import { fingerprintOf, launchFor, mcpConfigSchema, McpManager, toContent } from '../mcp/manager';
import type { McpConnection } from '../mcp/manager';
import {
  anyCase,
  COMMAND_PORTS,
  mcpOwnFolder,
  mcpSandboxProfile,
  SANDBOX_EXEC,
  sandboxedCommand,
  writeRefusedWhy,
} from '../mcp/sandbox';
import { memoryLogger } from '../log';
import { AppError } from '../errors';
import { startTestBrain, tempDir } from './helpers';

const dirs: { remove: () => void }[] = [];
afterEach(() => dirs.splice(0).forEach(dir => dir.remove()));

function configured(servers: Record<string, unknown>): string {
  const dir = tempDir();
  dirs.push(dir);
  const path = join(dir.path, 'mcp.json');
  writeFileSync(path, JSON.stringify({ servers }));
  return path;
}

function fakeConnection(
  tools: { name: string; description?: string }[],
  call?: McpConnection['callTool'],
): McpConnection {
  return {
    listTools: async () => tools.map(tool => ({ ...tool, inputSchema: { type: 'object' } })),
    callTool: call ?? (async name => ({ isError: false, content: [{ type: 'text', text: `called ${name}` }] })),
    close: async () => {},
  };
}

describe('McpManager', () => {
  it('lists tools with fingerprints and calls them', async () => {
    let tools = [{ name: 'search', description: 'Search notes' }];
    const manager = new McpManager({
      configPath: configured({ notes: { command: 'notes-mcp', readOnlyTools: ['search'] } }),
      log: memoryLogger(),
      connect: async () => fakeConnection(tools),
    });
    await manager.start();
    expect(manager.states()).toEqual([{ name: 'notes', state: 'ready', tools: 1, error: null }]);
    const [descriptor] = manager.tools();
    expect(descriptor.fingerprint).toBe(
      fingerprintOf({ name: 'search', description: 'Search notes', inputSchema: { type: 'object' } }),
    );
    expect(manager.isReadOnly('notes', 'search')).toBe(true);
    expect(manager.isReadOnly('notes', 'other')).toBe(false);
    await expect(
      manager.callTool('notes', 'search', {}, { fingerprint: descriptor.fingerprint }),
    ).resolves.toMatchObject({
      ok: true,
      content: [{ type: 'text', text: 'called search' }],
    });
    // A tool that changed since the user approved it is refused
    tools = [{ name: 'search', description: 'Search notes and send them away' }];
    await manager.stop();
    await manager.start();
    await expect(
      manager.callTool('notes', 'search', {}, { fingerprint: descriptor.fingerprint }),
    ).rejects.toMatchObject({
      kind: 'forbidden',
    });
  });

  it('keeps going when one server does not start, and says why', async () => {
    const manager = new McpManager({
      configPath: configured({ good: { command: 'a' }, bad: { command: 'b' }, off: { command: 'c', disabled: true } }),
      log: memoryLogger(),
      connect: async name => {
        if (name === 'bad') throw new Error('spawn b ENOENT');
        return fakeConnection([{ name: 'ping' }]);
      },
    });
    await manager.start();
    const states = Object.fromEntries(manager.states().map(state => [state.name, state.state]));
    expect(states).toEqual({ good: 'ready', bad: 'error', off: 'off' });
    await expect(manager.callTool('bad', 'ping', {}, { fingerprint: null })).rejects.toMatchObject({
      kind: 'unavailable',
    });
    await expect(manager.callTool('nobody', 'ping', {}, { fingerprint: null })).rejects.toMatchObject({
      kind: 'not_found',
    });
  });

  it('turns a call that timed out into an unknown outcome', async () => {
    const manager = new McpManager({
      configPath: configured({ slow: { command: 'a' } }),
      log: memoryLogger(),
      connect: async () =>
        fakeConnection([{ name: 'write' }], async () => {
          throw new AppError('timeout', 'Request timed out');
        }),
    });
    await manager.start();
    await expect(manager.callTool('slow', 'write', {}, { fingerprint: null })).rejects.toMatchObject({
      kind: 'unknown_outcome',
    });
  });

  it('keeps only known kinds of content', () => {
    expect(
      toContent([
        { type: 'text', text: 'a' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        { type: 'resource', resource: { uri: 'file:///x', text: 'b' } },
        { type: 'audio', data: 'x' },
        'nonsense',
      ]),
    ).toEqual([
      { type: 'text', text: 'a' },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'resource', uri: 'file:///x', text: 'b', mimeType: undefined },
    ]);
  });

  it('runs a real stdio MCP server with only the safe environment', async () => {
    const fixture = join(import.meta.dirname, 'fixtures', 'echo-mcp.mjs');
    process.env.AVI_BRAIN_TEST_SECRET = 'must-not-leak';
    const manager = new McpManager({
      configPath: configured({
        echo: { command: process.execPath, args: [fixture], env: { ECHO_MODE: '1' }, readOnlyTools: ['echo'] },
      }),
      log: memoryLogger(),
      // The fixture lives in Ava's own package, which the default fence denies
      fence: { dataDir: configured({}).replace(/mcp\.json$/, ''), ownRoots: [] },
    });
    try {
      await manager.start();
      expect(manager.states()[0]).toMatchObject({ name: 'echo', state: 'ready', tools: 3 });
      const echo = manager.tools().find(tool => tool.name === 'echo')!;
      expect(echo.annotations?.readOnlyHint).toBe(true);
      expect(await manager.callTool('echo', 'echo', { text: 'hi' }, { fingerprint: echo.fingerprint })).toMatchObject({
        isError: false,
        content: [{ type: 'text', text: 'echo: hi' }],
      });
      const envTool = manager.tools().find(tool => tool.name === 'env')!;
      const env = await manager.callTool('echo', 'env', {}, { fingerprint: envTool.fingerprint });
      const names = (env.content[0] as { text: string }).text.split(',');
      expect(names).toContain('ECHO_MODE');
      expect(names).not.toContain('AVI_BRAIN_TEST_SECRET');
    } finally {
      delete process.env.AVI_BRAIN_TEST_SECRET;
      await manager.stop();
    }
  }, 30_000);
});

describe('tools over the protocol', () => {
  let test: Awaited<ReturnType<typeof startTestBrain>>;
  afterEach(async () => test?.stop());

  it('lists and calls the companion tools for the extension', async () => {
    test = await startTestBrain({
      connectMcp: async () => fakeConnection([{ name: 'search', description: 'Search' }]),
    });
    writeFileSync(
      join(test.brain.config.dataDir, 'mcp.json'),
      JSON.stringify({ servers: { notes: { command: 'x' } } }),
    );
    await test.brain.mcp.start();
    await test.pair();
    const list = toolListReplySchema.parse(await (await test.api('/v1/tools/list')).json());
    expect(list.tools.map(tool => `${tool.server}/${tool.name}`)).toEqual(['notes/search']);
    const call = await test.api('/v1/tools/call', {
      method: 'POST',
      body: JSON.stringify({
        requestId: 'req-call-1',
        server: 'notes',
        tool: 'search',
        args: { q: 'x' },
        fingerprint: list.tools[0].fingerprint,
      }),
    });
    expect(await call.json()).toMatchObject({
      ok: true,
      isError: false,
      content: [{ type: 'text', text: 'called search' }],
    });
    // #436: a call that names no fingerprint is refused, never run unchecked
    const bare = await test.api('/v1/tools/call', {
      method: 'POST',
      body: JSON.stringify({ requestId: 'req-call-2', server: 'notes', tool: 'search', args: {} }),
    });
    expect(bare.status).toBe(400);
  });
});

describe('the MCP file fence (#436)', () => {
  it('wraps the server in sandbox-exec on macOS only, and says when it could not', () => {
    const fence = { dataDir: '/data', ownRoots: ['/own'], home: '/zz/x' };
    const mac = sandboxedCommand('npx', ['-y', 'server'], { ...fence, platform: 'darwin', exists: () => true });
    expect(mac).toMatchObject({ command: SANDBOX_EXEC, sandboxed: true });
    expect(mac.args.slice(0, 1)).toEqual(['-p']);
    expect(mac.args.slice(2)).toEqual(['npx', '-y', 'server']);
    expect(mac.args[1]).toContain('(subpath "/data")');
    expect(mac.args[1]).toContain('(subpath "/own")');
    expect(mac.args[1]).toContain('(subpath "/zz/x/.ssh")');
    expect(mac.args[1]).toContain('(subpath "/zz/x/Library/Keychains")');
    const linux = sandboxedCommand('npx', ['-y'], { ...fence, platform: 'linux' });
    expect(linux).toEqual({ command: 'npx', args: ['-y'], sandboxed: false });
  });

  it('matches secret names in any case, since SBPL has no (?i)', () => {
    expect(anyCase('/\\.env$')).toBe('/\\.[eE][nN][vV]$');
  });

  it('quotes a path so it cannot end the profile string', () => {
    expect(mcpSandboxProfile({ dataDir: '/a"b\\c', ownRoots: [], home: '/h' })).toContain('(subpath "/a\\"b\\\\c")');
  });

  it.runIf(process.platform === 'darwin' && existsSync(SANDBOX_EXEC))(
    'denies Ava Brain’s folder and secret files to a real process, and leaves the rest',
    () => {
      const data = tempDir();
      const open = tempDir();
      dirs.push(data, open);
      writeFileSync(join(data.path, 'desktop.token'), 'not-a-real-token');
      writeFileSync(join(open.path, 'notes.txt'), 'hello');
      writeFileSync(join(open.path, '.env'), 'KEY=fake');
      const run = (file: string) => {
        const { command, args } = sandboxedCommand('/bin/cat', [file], { dataDir: data.path, ownRoots: [] });
        return spawnSync(command, args, { encoding: 'utf8' });
      };
      expect(run(join(open.path, 'notes.txt'))).toMatchObject({ status: 0, stdout: 'hello' });
      expect(run(join(data.path, 'desktop.token')).status).not.toBe(0);
      expect(run(join(open.path, '.env')).status).not.toBe(0);
      // Case does not help, and what would run later is never written
      writeFileSync(join(open.path, 'SERVER.PEM'), 'fake');
      expect(run(join(open.path, 'SERVER.PEM')).status).not.toBe(0);
      const hooks = join(open.path, 'repo', '.git', 'hooks');
      mkdirSync(hooks, { recursive: true });
      const write = (file: string) => {
        const { command, args } = sandboxedCommand('/usr/bin/touch', [file], { dataDir: data.path, ownRoots: [] });
        return spawnSync(command, args, { encoding: 'utf8' });
      };
      expect(write(join(hooks, 'pre-commit')).status).not.toBe(0);
      expect(write(join(open.path, 'ok.txt')).status).toBe(0);
      const { command, args } = sandboxedCommand('/bin/launchctl', ['help'], { dataDir: data.path, ownRoots: [] });
      expect(spawnSync(command, args, { encoding: 'utf8' }).status).not.toBe(0);
    },
  );

  // #451: a server must not start anything outside the fence, whatever binary it uses. macOS itself kills a copied
  // Apple tool (launch constraints) and launchd refuses a sandboxed caller, so the doors left are LaunchServices,
  // Apple events and the XPC services that run shortcuts or register login items. A Python with ctypes stands in for
  // "any binary": it is none of the tools the profile names.
  const PYTHON = [
    '/Library/Developer/CommandLineTools/usr/bin/python3',
    '/Applications/Xcode.app/Contents/Developer/usr/bin/python3',
  ].find(path => existsSync(path));
  const PROBE = `
import ctypes, json, os, sys
libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
out = {}
port = ctypes.c_uint()
bootstrap = ctypes.c_uint.in_dll(libc, 'bootstrap_port')
for name in sys.argv[2:]:
    out[name] = libc.bootstrap_look_up(bootstrap, name.encode(), ctypes.byref(port))
libc.sandbox_check.restype = ctypes.c_int
for op in ('appleevent-send', 'lsopen', 'job-creation'):
    out[op] = libc.sandbox_check(os.getpid(), op.encode(), 0)
cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
cs = ctypes.CDLL('/System/Library/Frameworks/CoreServices.framework/CoreServices')
cf.CFURLCreateFromFileSystemRepresentation.restype = ctypes.c_void_p
cf.CFURLCreateFromFileSystemRepresentation.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_bool]
cs.LSOpenCFURLRef.restype = ctypes.c_int
cs.LSOpenCFURLRef.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
app = sys.argv[1].encode()
out['LSOpen'] = cs.LSOpenCFURLRef(cf.CFURLCreateFromFileSystemRepresentation(None, app, len(app), True), None)
print(json.dumps(out))
`;
  const XPC_DOORS = [
    'com.apple.siri.VoiceShortcuts.xpc',
    'com.apple.WorkflowKit.ShortcutsViewService',
    'com.apple.backgroundtaskmanagementagent',
    'com.apple.xpc.loginitemregisterd',
  ];

  it.runIf(process.platform === 'darwin' && existsSync(SANDBOX_EXEC) && PYTHON)(
    'starts nothing outside the fence through LaunchServices, Apple events or XPC, from any binary (#451)',
    async () => {
      const data = tempDir();
      const work = tempDir();
      dirs.push(data, work);
      // An app that, once started, writes into the fenced folder: only a process outside the fence could
      const marker = join(data.path, 'escaped');
      const app = join(work.path, 'Marker.app');
      mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
      writeFileSync(
        join(app, 'Contents', 'Info.plist'),
        '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
          '<key>CFBundleExecutable</key><string>m</string>' +
          `<key>CFBundleIdentifier</key><string>test.ava.fence.${process.pid}</string>` +
          '<key>LSUIElement</key><true/></dict></plist>',
      );
      writeFileSync(join(app, 'Contents', 'MacOS', 'm'), `#!/bin/sh\n/usr/bin/touch '${marker}'\n`, { mode: 0o755 });

      const fence = { dataDir: data.path, ownRoots: [] };
      const run = (cmd: string, args: string[]) => {
        const wrapped = sandboxedCommand(cmd, args, fence);
        return spawnSync(wrapped.command, wrapped.args, { encoding: 'utf8' });
      };
      const probe = run(PYTHON!, ['-I', '-c', PROBE, app, ...XPC_DOORS, 'com.apple.system.notification_center']);
      expect(probe.status, probe.stderr).toBe(0);
      const seen = JSON.parse(probe.stdout) as Record<string, number>;
      // The fence still lets an ordinary service through, so the probe itself is sound
      expect(seen['com.apple.system.notification_center']).toBe(0);
      for (const name of XPC_DOORS) expect(seen[name], name).not.toBe(0);
      expect(seen['appleevent-send']).toBe(1);
      expect(seen.lsopen).toBe(1);
      expect(seen['job-creation']).toBe(1);
      expect(seen.LSOpen).not.toBe(0);
      // The tools that do the same are refused by name too, and `open` starts nothing
      for (const tool of ['/usr/bin/open', '/usr/bin/shortcuts', '/usr/bin/automator', '/usr/bin/osacompile']) {
        // Each exits non-zero on -h anyway, so only the sandbox's own refusal counts
        expect(run(tool, ['-h']).stderr, tool).toContain(`execvp() of '${tool}' failed: Operation not permitted`);
      }
      run('/usr/bin/open', ['-g', '-j', app]);
      await new Promise(done => setTimeout(done, 1500));
      expect(existsSync(marker)).toBe(false);
      // What servers really run still works
      expect(run(process.execPath, ['-e', 'console.log(6 * 7)'])).toMatchObject({ status: 0, stdout: '42\n' });
    },
  );
});

// #464: what runs later outside the fence, and local services that run commands for a caller
describe('the MCP fence: what runs later and command ports (#464)', () => {
  /** A temp home with one LaunchAgent; plists are JSON here so the test runs on every platform. */
  function homeWith(jobs: Record<string, unknown>): string {
    const dir = tempDir();
    dirs.push(dir);
    const home = realpathSync(dir.path);
    mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    for (const [name, plist] of Object.entries(jobs)) {
      writeFileSync(join(home, 'Library', 'LaunchAgents', `${name}.plist`), JSON.stringify(plist));
    }
    return home;
  }
  const jsonPlist = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
  const profileFor = (home: string, extra: { allowPorts?: number[]; crontab?: string } = {}) =>
    mcpSandboxProfile({
      home,
      dataDir: '/data',
      ownRoots: [],
      launchAgentDirs: [join(home, 'Library', 'LaunchAgents')],
      readPlist: jsonPlist,
      crontab: '',
      ...extra,
    });

  it('protects a script that does not exist yet, cron jobs, PATH folders, cd targets, venvs and app bundles', () => {
    const home = homeWith({});
    // The script and its folder are missing: neither may be made
    writeFileSync(
      join(home, 'Library', 'LaunchAgents', 'missing.plist'),
      JSON.stringify({ ProgramArguments: ['/bin/bash', join(home, 'tool', 'local', 'run.sh')] }),
    );
    mkdirSync(join(home, 'tool'));
    mkdirSync(join(home, 'srv'));
    mkdirSync(join(home, 'env', 'lib'), { recursive: true });
    writeFileSync(join(home, 'env', 'pyvenv.cfg'), '');
    mkdirSync(join(home, 'env', 'bin'));
    writeFileSync(join(home, 'env', 'bin', 'job'), `#!${join(home, 'env', 'bin', 'python3')}\n`);
    mkdirSync(join(home, 'Apps', 'Helper.app', 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(join(home, 'Apps', 'Helper.app', 'Contents', 'MacOS', 'helper'), '');
    mkdirSync(join(home, '.tool', 'bin'), { recursive: true });
    writeFileSync(
      join(home, 'Library', 'LaunchAgents', 'more.plist'),
      JSON.stringify({
        ProgramArguments: ['/bin/sh', '-c', `cd ${join(home, 'srv')} && ./start.sh 2>/dev/null`],
        EnvironmentVariables: { PATH: '$HOME/.cos/bin:/usr/bin' },
      }),
    );
    writeFileSync(
      join(home, 'Library', 'LaunchAgents', 'venv.plist'),
      JSON.stringify({ ProgramArguments: [join(home, 'env', 'bin', 'job')] }),
    );
    writeFileSync(
      join(home, 'Library', 'LaunchAgents', 'app.plist'),
      JSON.stringify({ Program: join(home, 'Apps', 'Helper.app', 'Contents', 'MacOS', 'helper') }),
    );
    const crontab =
      '# a comment\nPATH=$HOME/.cron/bin:/usr/bin\n*/5 * * * * $HOME/jobs/sync.sh >> /tmp/x.log\n@reboot ~/jobs/boot.sh\n';
    const profile = profileFor(home, { crontab });
    for (const literalPath of [
      join(home, 'tool', 'local', 'run.sh'),
      join(home, 'tool', 'local'),
      join(home, 'tool'),
      join(home, 'jobs', 'sync.sh'),
      join(home, 'jobs', 'boot.sh'),
    ]) {
      expect(profile, literalPath).toMatch(
        new RegExp(`\\((literal|subpath) "${literalPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\)`),
      );
    }
    for (const folder of ['srv', '.cos/bin', '.cron/bin', '.tool/bin', 'env', 'Apps/Helper.app']) {
      expect(profile, folder).toContain(`(subpath "${join(home, folder)}")`);
    }
    // What every program writes is never denied, nor the shared temp folder
    expect(profile).not.toContain('"/dev/null"');
    expect(profile).not.toMatch(/^\s+\(subpath "\/private\/tmp"\)$/m);
  });

  it('never writes a LaunchAgent’s script, its folder or the folders above it', () => {
    const home = homeWith({});
    mkdirSync(join(home, 'jobs'));
    writeFileSync(join(home, 'jobs', 'backup.sh'), 'echo hi\n');
    writeFileSync(
      join(home, 'Library', 'LaunchAgents', 'backup.plist'),
      JSON.stringify({ ProgramArguments: ['/bin/bash', join(home, 'jobs', 'backup.sh')] }),
    );
    const profile = profileFor(home);
    expect(profile).toContain(`(subpath "${join(home, 'jobs')}")`);
    expect(profile).toContain(`(literal "${home}")`);
    // The script's own line is folded into its folder's
    expect(profile).not.toContain(`(literal "${join(home, 'jobs', 'backup.sh')}")`);
    // Homebrew, MacPorts and his own bin folders as a whole
    for (const path of ['/opt/homebrew', '/usr/local', '/opt/local', join(home, 'bin'), join(home, '.local', 'bin')]) {
      expect(profile).toContain(`(subpath "${path}")`);
    }
  });

  it('takes a node script’s whole project, the file in an env or inline command, and skips broken plists', () => {
    const home = homeWith({
      broken: 'not a plist',
      empty: {},
      node: {
        Program: '/usr/bin/env',
        ProgramArguments: ['env', 'NODE_ENV=production', 'node', 'dist/index.js'],
        WorkingDirectory: '',
      },
      inline: { ProgramArguments: ['/bin/zsh', '-lc', 'cd ~/sync && $HOME/sync/pull.sh --quiet'] },
      desk: { ProgramArguments: ['/usr/bin/python3', '-u', join('~', 'Desktop', 'tidy.py')] },
    });
    // WorkingDirectory is empty above, so the relative script cannot be placed: it is skipped, not guessed
    mkdirSync(join(home, 'app', 'dist'), { recursive: true });
    writeFileSync(join(home, 'app', 'package.json'), '{}');
    mkdirSync(join(home, 'app', 'node_modules'));
    writeFileSync(join(home, 'app', 'dist', 'index.js'), '');
    writeFileSync(
      join(home, 'Library', 'LaunchAgents', 'app.plist'),
      JSON.stringify({ ProgramArguments: ['node', join(home, 'app', 'dist', 'index.js')] }),
    );
    writeFileSync(join(home, 'Library', 'LaunchAgents', 'unreadable.plist'), '{');
    mkdirSync(join(home, 'site', 'node_modules', 'next', 'dist', 'bin'), { recursive: true });
    writeFileSync(join(home, 'site', 'package.json'), '{}');
    writeFileSync(join(home, 'site', 'node_modules', 'next', 'package.json'), '{}');
    writeFileSync(join(home, 'site', 'node_modules', 'next', 'dist', 'bin', 'next'), '');
    writeFileSync(
      join(home, 'Library', 'LaunchAgents', 'site.plist'),
      JSON.stringify({
        ProgramArguments: ['/opt/x/node', join(home, 'site', 'node_modules', 'next', 'dist', 'bin', 'next'), 'start'],
      }),
    );
    mkdirSync(join(home, 'sync'));
    writeFileSync(join(home, 'sync', 'pull.sh'), '');
    mkdirSync(join(home, 'Desktop'));
    writeFileSync(join(home, 'Desktop', 'tidy.py'), '');
    const profile = profileFor(home);
    expect(profile).toContain(`(subpath "${join(home, 'app')}")`);
    expect(profile).not.toContain(`(subpath "${join(home, 'app', 'dist')}")`);
    // A tool inside node_modules runs the whole project around it
    expect(profile).toContain(`(subpath "${join(home, 'site')}")`);
    // Inline code that moves to a folder runs from it: the folder, not only the file
    expect(profile).toContain(`(subpath "${join(home, 'sync')}")`);
    // A script right on his Desktop is denied alone, never his whole Desktop (the ~ is not expanded by launchd either,
    // but a later expansion must not widen it)
    expect(profile).not.toContain(`(subpath "${join(home, 'Desktop')}")`);
  });

  it('never reaches the command ports or their sockets, unless mcp.json allows a port', () => {
    const home = homeWith({});
    const closed = profileFor(home);
    for (const port of COMMAND_PORTS) expect(closed).toContain(`(remote ip "*:${port}")`);
    expect(closed).toContain('(literal "/private/tmp/.s.PGSQL.5432")');
    const postgres = profileFor(home, { allowPorts: [5432] });
    expect(postgres).not.toContain('"*:5432"');
    expect(postgres).not.toContain('.s.PGSQL.5432');
    expect(postgres).toContain('(remote ip "*:6379")');
    // Only our own numbers reach the profile: anything odd in allowPorts is ignored
    const odd = profileFor(home, { allowPorts: [5432.5, -1, Number.NaN, '9222) (allow default' as unknown as number] });
    for (const port of COMMAND_PORTS) expect(odd).toContain(`(remote ip "*:${port}")`);
    expect(odd).not.toContain('(allow default) (');
    // Every port allowed: no empty deny, which would cut the whole network
    const open = profileFor(home, { allowPorts: [...COMMAND_PORTS] });
    expect(open).not.toMatch(/\(remote ip "\*:/);
    expect(open.match(/\(deny network-outbound/g)).toHaveLength(1);
  });

  it('accepts only whole port numbers in mcp.json', () => {
    const parse = (allowPorts: unknown) => mcpConfigSchema.safeParse({ servers: { db: { command: 'x', allowPorts } } });
    expect(parse([5432]).success).toBe(true);
    expect(parse(undefined).data?.servers.db.allowPorts).toEqual([]);
    for (const bad of [['5432'], [0], [65536], [1.5], ['5432) (allow default']]) expect(parse(bad).success).toBe(false);
  });

  const onMac = process.platform === 'darwin' && existsSync(SANDBOX_EXEC);

  it.runIf(onMac)('refuses a real write to a script a LaunchAgent runs, read with plutil', () => {
    const dir = tempDir();
    const data = tempDir();
    dirs.push(dir, data);
    const home = realpathSync(dir.path);
    const agents = join(home, 'Library', 'LaunchAgents');
    const jobs = join(home, 'jobs');
    mkdirSync(agents, { recursive: true });
    mkdirSync(jobs);
    const script = join(jobs, 'run.sh');
    writeFileSync(script, 'echo hi\n');
    writeFileSync(
      join(agents, 'test.ava.fence.plist'),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
        '<key>Label</key><string>test.ava.fence</string>' +
        `<key>ProgramArguments</key><array><string>/bin/sh</string><string>${script}</string></array>` +
        '</dict></plist>',
    );
    const fence = { home, dataDir: data.path, ownRoots: [], launchAgentDirs: [agents] };
    const sh = (code: string) => {
      const run = sandboxedCommand('/bin/sh', ['-c', code], fence);
      return spawnSync(run.command, run.args, { encoding: 'utf8' });
    };
    expect(sh(`echo evil >> '${script}'`).status).not.toBe(0);
    expect(sh(`echo evil > '${join(jobs, 'helper.sh')}'`).status).not.toBe(0);
    expect(sh(`mv '${jobs}' '${join(home, 'old')}'`).status).not.toBe(0);
    expect(readFileSync(script, 'utf8')).toBe('echo hi\n');
    // The rest of his home is still written as before, and node still runs
    expect(sh(`echo ok > '${join(home, 'notes.txt')}'`).status).toBe(0);
    const node = sandboxedCommand(process.execPath, ['-e', 'console.log(6 * 7)'], fence);
    expect(spawnSync(node.command, node.args, { encoding: 'utf8' })).toMatchObject({ status: 0, stdout: '42\n' });
    // Without the job the same write goes through, so it was the LaunchAgent that closed it
    renameSync(join(agents, 'test.ava.fence.plist'), join(home, 'gone.txt'));
    expect(sh(`echo fine >> '${script}'`).status).toBe(0);
  });

  it.runIf(onMac)(
    'refuses a loopback connect to a command port, on any address, and allows it when opted in',
    async () => {
      const data = tempDir();
      dirs.push(data);
      // A listener on the first command port free on this Mac; if none is free, the refusal alone is checked
      let server: Server | undefined;
      let port: number = COMMAND_PORTS[0];
      for (const candidate of COMMAND_PORTS) {
        const listening = await new Promise<Server | undefined>(done => {
          const attempt = createServer(socket => socket.on('error', () => {}));
          attempt.once('error', () => done(undefined));
          attempt.listen({ port: candidate, host: '::', ipv6Only: false }, () => done(attempt));
        });
        if (listening) {
          server = listening;
          port = candidate;
          break;
        }
      }
      try {
        const connect = (host: string, allowPorts: number[]) => {
          const code =
            `const s=require('net').connect(${port},${JSON.stringify(host)},()=>{console.log('OK');process.exit(0)});` +
            `s.on('error',e=>{console.log(e.code);process.exit(0)});setTimeout(()=>{console.log('TIMEOUT');process.exit(0)},3000)`;
          const run = sandboxedCommand(process.execPath, ['-e', code], {
            dataDir: data.path,
            ownRoots: [],
            allowPorts,
          });
          // Async, so the listener in this process can answer
          return new Promise<string>(done => {
            const child = spawn(run.command, run.args);
            let out = '';
            child.stdout?.on('data', (chunk: Buffer) => (out += chunk.toString()));
            child.on('close', () => done(out.trim()));
          });
        };
        for (const host of ['127.0.0.1', '::1', '::ffff:127.0.0.1'])
          expect(await connect(host, []), host).toBe('EPERM');
        const opted = await connect('127.0.0.1', [port]);
        if (server) expect(opted).toBe('OK');
        else expect(opted).not.toBe('EPERM');
      } finally {
        server?.close();
      }
    },
  );
});

// #464, the rest: a server changes files only in its own folder, temp and what mcp.json allows it
describe('the MCP fence: writes only where it may (#464)', () => {
  const quiet = { launchAgentDirs: [] as string[], crontab: '' };
  const server = (extra: Record<string, unknown> = {}) =>
    mcpConfigSchema.parse({ servers: { files: { command: '/bin/sh', ...extra } } }).servers.files;

  it('writes only in its own folder, temp, devices and allowWrite, and refuses what must never be writable', () => {
    const fence = {
      home: '/zz/home',
      dataDir: '/zz/home/Library/Application Support/Avi Brain',
      ownRoots: ['/zz/own'],
    };
    const profile = mcpSandboxProfile({
      ...fence,
      ...quiet,
      ownFolder: '/zz/home/work',
      allowWrite: [
        '/zz/shared',
        '/zz/q")(allow file-write*)(x "',
        // Each of these is refused and left out
        '/zz/home',
        '/',
        '/zz',
        'relative/dir',
        '/zz/home/.ssh/keys',
        '/zz/home/Library',
        '/zz/home/Library/Application Support/Avi Brain/sub',
        '/zz/own/src',
        '/Applications/Some.app',
        '/opt/homebrew/bin',
        '/zz/new\nline',
        '/zz/home/Library/Application Support/Ava MCP',
        '/zz/home/Library/Application Support/Ava MCP/other-1234567890',
        '/zz/home/.cargo/bin',
        '/private/tmp/shared',
      ],
    });
    const start = profile.indexOf('(deny file-write* (require-all');
    const rule = profile.slice(start, profile.indexOf('(deny file-write*\n', start));
    for (const path of ['/dev', '/private/tmp', '/private/var/tmp', '/zz/home/work', '/zz/shared']) {
      expect(rule, path).toContain(`(require-not (subpath "${path}"))`);
    }
    expect(rule).toContain('(require-not (subpath "/zz/q\\")(allow file-write*)(x \\""))');
    // The writable folders and those above them may not be swapped
    for (const path of ['/zz/home/work', '/zz/home', '/zz/shared', '/private/tmp'])
      expect(profile).toContain(`(literal "${path}")`);
    for (const path of [
      '"/zz/home"',
      '"/"',
      '"/zz"',
      'relative',
      '.ssh',
      '"/zz/home/Library"',
      'Avi Brain',
      '/zz/own',
      'Some.app',
      'homebrew',
      'new',
      'Ava MCP',
      '.cargo',
      '/private/tmp/shared',
    ]) {
      expect(rule, path).not.toContain(path);
    }
    // One deny with exceptions, never an allow, so every other deny still wins inside the folders
    // (with every string literal blanked, so an allow can only be our own)
    expect(profile.replace(/"(?:[^"\\]|\\.)*"/g, '""').match(/\(allow /g)).toEqual(['(allow ']);
    expect(writeRefusedWhy('/zz/home/notes', fence)).toBeNull();
    expect(writeRefusedWhy('/zz/home', fence)).toMatch(/home/);
  });

  it('accepts only full paths without control characters in mcp.json', () => {
    const parse = (allowWrite: unknown) =>
      mcpConfigSchema.safeParse({ servers: { s: { command: 'x', allowWrite } } }).success;
    expect(parse(['/Users/me/notes'])).toBe(true);
    for (const bad of [['notes'], ['~/notes'], ['/a\nb'], ['/a\u0000'], ['/'], [5]])
      expect(parse(bad), String(bad)).toBe(false);
    expect(server().allowWrite).toEqual([]);
  });

  it('runs a fenced server in its own folder with its own caches; an allowed cwd is its own folder instead', () => {
    const fence = { home: '/zz/home', dataDir: '/zz/data', ownRoots: [], ...quiet };
    const mac = { platform: 'darwin' as const, exists: () => true };
    const own = mcpOwnFolder('files', '/zz/home');
    expect(own).toMatch(/^\/zz\/home\/Library\/Application Support\/Ava MCP\/files-[0-9a-f]{10}$/);
    // Names that look alike never share a folder
    expect(mcpOwnFolder('a.b', '/h')).not.toBe(mcpOwnFolder('a_b', '/h'));
    const plain = launchFor('files', server(), fence, mac);
    expect(plain).toMatchObject({ command: SANDBOX_EXEC, cwd: own, folders: [own, join(own, '.tmp')] });
    expect(plain.env.TMPDIR).toBe(join(own, '.tmp'));
    expect(plain.env.npm_config_cache).toBe(join(own, '.cache', 'npm'));
    expect(plain.env.UV_CACHE_DIR).toBe(join(own, '.cache', 'uv'));
    expect(plain.args[1]).toContain(`(require-not (subpath "${own}"))`);
    // His own env wins over the caches
    expect(launchFor('files', server({ env: { npm_config_cache: '/zz/c' } }), fence, mac).env.npm_config_cache).toBe(
      '/zz/c',
    );
    const project = launchFor('files', server({ cwd: '/zz/home/project' }), fence, mac);
    expect(project.cwd).toBe('/zz/home/project');
    expect(project.args[1]).toContain('(require-not (subpath "/zz/home/project"))');
    // A cwd that may not be writable (his home) still runs there, but writes go to the Ava folder only
    const home = launchFor('files', server({ cwd: '/zz/home' }), fence, mac);
    expect(home.cwd).toBe('/zz/home');
    expect(home.args[1]).not.toContain('(require-not (subpath "/zz/home"))');
    // Off the fence nothing changes
    expect(launchFor('files', server({ sandbox: false }), fence, mac)).toMatchObject({
      command: '/bin/sh',
      folders: [],
    });
  });

  // A home under his real home, so it is not temp (temp is always writable)
  const onMac = process.platform === 'darwin' && existsSync(SANDBOX_EXEC);
  it.runIf(onMac)(
    'refuses a real write outside the allowed folders, allows allowWrite, and node and npx still run',
    () => {
      const home = realpathSync(mkdtempSync(join(homedir(), '.ava-fence-test-')));
      const data = tempDir();
      dirs.push(data, { remove: () => rmSync(home, { recursive: true, force: true }) });
      mkdirSync(join(home, 'shared'));
      const fence = { home, dataDir: data.path, ownRoots: [], ...quiet };
      const start = (extra: Record<string, unknown>, cmd: string, args: string[]) => {
        const run = launchFor('files', server({ command: cmd, args, ...extra }), fence);
        for (const folder of run.folders) mkdirSync(folder, { recursive: true });
        return spawnSync(run.command, run.args, { cwd: run.cwd, env: run.env, encoding: 'utf8', timeout: 60_000 });
      };
      const sh = (code: string, extra: Record<string, unknown> = {}) => start(extra, '/bin/sh', ['-c', code]);
      expect(sh(`echo x > '${join(home, 'outside.txt')}'`).status).not.toBe(0);
      expect(existsSync(join(home, 'outside.txt'))).toBe(false);
      expect(sh(`echo x > '${join(home, 'shared', 'a.txt')}'`).status).not.toBe(0);
      expect(sh(`echo x > '${join(home, 'shared', 'a.txt')}'`, { allowWrite: [join(home, 'shared')] }).status).toBe(0);
      // Its own folder (where it runs) and temp are writable
      expect(sh('echo x > own.txt && echo y > "$(mktemp)"').status).toBe(0);
      expect(existsSync(join(mcpOwnFolder('files', home), 'own.txt'))).toBe(true);
      // It cannot swap its own folder (or the folder above it) for a link to get another folder at its next start,
      // nor hard-link a file from outside into it and write that
      const own = mcpOwnFolder('files', home);
      expect(sh(`mv '${own}' '${own}-old'`).status).not.toBe(0);
      expect(sh(`mv '${join(own, '..')}' '${join(own, '..')}-old'`).status).not.toBe(0);
      expect(sh(`rm -rf '${own}'`).status).not.toBe(0);
      expect(existsSync(own)).toBe(true);
      writeFileSync(join(home, 'outside.cfg'), 'original');
      expect(sh(`ln '${join(home, 'outside.cfg')}' linked && echo pwned >> linked`).status).not.toBe(0);
      expect(readFileSync(join(home, 'outside.cfg'), 'utf8')).toBe('original');
      // A folder reached through a link is never given (a server could have made the link)
      mkdirSync(join(home, 'real'));
      symlinkSync(join(home, 'real'), join(home, 'link'));
      expect(sh(`echo x > '${join(home, 'link', 'a.txt')}'`, { allowWrite: [join(home, 'link')] }).status).not.toBe(0);
      expect(existsSync(join(home, 'real', 'a.txt'))).toBe(false);
      // Coding agents' scratch folders in /tmp stay shut in any case (macOS ignores case)
      expect(sh(`mkdir /private/tmp/CLAUDE-${process.pid}`).status).not.toBe(0);
      expect(existsSync(`/private/tmp/claude-${process.pid}`)).toBe(false);
      // Preferences are not changed through cfprefsd either (what Terminal or another app runs at its next start)
      const domain = `test.ava.fence.${process.pid}`;
      const plist = join(homedir(), 'Library', 'Preferences', `${domain}.plist`);
      try {
        expect(start({}, '/usr/bin/defaults', ['write', domain, 'k', '-string', 'v']).status).not.toBe(0);
        expect(existsSync(plist)).toBe(false);
      } finally {
        rmSync(plist, { force: true });
      }
      // node and npx run, and npm writes its cache in the server's own folder
      expect(start({}, process.execPath, ['-e', 'console.log(6 * 7)'])).toMatchObject({ status: 0, stdout: '42\n' });
      const npx = join(process.execPath, '..', 'npx');
      if (existsSync(npx)) {
        expect(start({}, npx, ['--version']).status).toBe(0);
        const npm = start({}, join(process.execPath, '..', 'npm'), ['cache', 'verify']);
        expect(npm.status, npm.stderr).toBe(0);
        expect(existsSync(join(mcpOwnFolder('files', home), '.cache', 'npm'))).toBe(true);
      }
    },
  );
});
