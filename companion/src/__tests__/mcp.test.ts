import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toolListReplySchema } from '@protocol';
import { fingerprintOf, McpManager, toContent } from '../mcp/manager';
import type { McpConnection } from '../mcp/manager';
import { anyCase, mcpSandboxProfile, SANDBOX_EXEC, sandboxedCommand } from '../mcp/sandbox';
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
      const probe = run(PYTHON!, ['-I', '-c', PROBE, app, ...XPC_DOORS, 'com.apple.cfprefsd.agent']);
      expect(probe.status, probe.stderr).toBe(0);
      const seen = JSON.parse(probe.stdout) as Record<string, number>;
      // The fence still lets an ordinary service through, so the probe itself is sound
      expect(seen['com.apple.cfprefsd.agent']).toBe(0);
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
