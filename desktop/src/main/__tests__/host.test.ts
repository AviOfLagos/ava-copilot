import { describe, expect, it } from 'vitest';
import { BrainHost, commandFromPlist, CRASHES_MAX, hostLine, LAUNCH_AGENT_LABEL } from '../host';
import type { BrainCommand, ChildLike, HostState } from '../host';

// Stand-ins only: no launchctl, no Ava Brain, no files of his are touched
const HOME = '/Users/test';
const APP = '/Users/test/Library/Application Support/Ava';
const PLIST = `${HOME}/Library/LaunchAgents/${LAUNCH_AGENT_LABEL}.plist`;
const PLIST_JSON = JSON.stringify({
  Label: LAUNCH_AGENT_LABEL,
  ProgramArguments: [
    '/brain/Ava Brain.app/Contents/MacOS/ava-brain',
    '/opt/homebrew/bin/node',
    '/repo/companion/dist/nex-brain.mjs',
    'start',
  ],
  WorkingDirectory: '/repo/companion',
  EnvironmentVariables: { EVE_TELEMETRY_DISABLED: '1', PATH: '/usr/bin:/bin' },
  StandardOutPath: `${HOME}/Library/Logs/Avi Brain/brain.log`,
});

class FakeChild implements ChildLike {
  static next = 100;
  pid = FakeChild.next++;
  killed: NodeJS.Signals[] = [];
  private exits: (() => void)[] = [];
  private errors: ((error: Error) => void)[] = [];
  kill(signal: NodeJS.Signals) {
    this.killed.push(signal);
    if (signal === 'SIGTERM') this.exit();
    return true;
  }
  on(event: 'exit' | 'error', listener: (...args: never[]) => void) {
    if (event === 'exit') this.exits.push(listener as () => void);
    else this.errors.push(listener as (error: Error) => void);
    return this;
  }
  exit() {
    for (const listener of [...this.exits]) listener();
  }
  fail(error: Error) {
    for (const listener of [...this.errors]) listener(error);
  }
}

function setup(
  options: {
    plist?: boolean;
    loaded?: boolean;
    answers?: boolean;
    record?: string;
    bootstrapFails?: boolean;
    bundled?: BrainCommand;
  } = {},
) {
  const files = new Map<string, string>();
  if (options.plist ?? true) files.set(PLIST, '<plist/>');
  if (options.record) files.set(`${APP}/brain-host.json`, options.record);
  let loaded = options.loaded ?? true;
  let answers = options.answers ?? false;
  const calls: string[] = [];
  const children: FakeChild[] = [];
  const spawned: BrainCommand[] = [];
  const states: HostState[] = [];
  const timers: (() => void)[] = [];
  const login: boolean[] = [];
  let now = 0;
  let gate: Promise<void> = Promise.resolve();
  const host = new BrainHost({
    home: HOME,
    uid: 501,
    appData: APP,
    bundled: options.bundled ?? null,
    exec: async (command, args) => {
      calls.push([command, ...args].join(' '));
      if (command === '/usr/bin/plutil')
        return files.has(args.at(-1)!) ? { code: 0, stdout: PLIST_JSON } : { code: 1, stdout: '' };
      if (args[0] === 'print') return { code: loaded ? 0 : 1, stdout: '' };
      if (args[0] === 'bootout') loaded = false;
      if (args[0] === 'bootstrap') {
        if (options.bootstrapFails) return { code: 5, stdout: '' };
        loaded = true;
      }
      return { code: 0, stdout: '' };
    },
    spawn: command => {
      spawned.push(command);
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    readFile: async path => files.get(path) ?? null,
    writeFile: async (path, text) => void files.set(path, text),
    rename: async (from, to) => {
      files.set(to, files.get(from)!);
      files.delete(from);
    },
    answers: async () => {
      await gate;
      return answers;
    },
    loginItem: open => login.push(open),
    onState: state => states.push(state),
    now: () => now,
    sleep: async () => undefined,
    setTimer: run => timers.push(run),
    clearTimer: () => undefined,
  });
  return {
    host,
    files,
    calls,
    children,
    spawned,
    states,
    timers,
    login,
    setAnswers: (value: boolean) => (answers = value),
    // Holds the port check open until the returned function is called
    holdCheck: () => {
      let open: () => void = () => undefined;
      gate = new Promise(resolve => (open = resolve));
      return () => {
        gate = Promise.resolve();
        open();
      };
    },
    tick: (ms: number) => (now += ms),
  };
}

describe('commandFromPlist', () => {
  it('reads how the LaunchAgent starts Ava Brain', () => {
    expect(commandFromPlist(PLIST_JSON)).toEqual({
      program: '/brain/Ava Brain.app/Contents/MacOS/ava-brain',
      args: ['/opt/homebrew/bin/node', '/repo/companion/dist/nex-brain.mjs', 'start'],
      cwd: '/repo/companion',
      env: { EVE_TELEMETRY_DISABLED: '1', PATH: '/usr/bin:/bin' },
      log: `${HOME}/Library/Logs/Avi Brain/brain.log`,
    });
    expect(commandFromPlist('not json')).toBeNull();
    expect(commandFromPlist(JSON.stringify({ ProgramArguments: ['node', 'x'] }))).toBeNull();
  });
});

describe('BrainHost', () => {
  it('takes Ava Brain over from the LaunchAgent once, keeping its plist aside', async () => {
    const test = setup();
    await test.host.start();
    expect(test.calls).toContain(`/bin/launchctl bootout gui/501/${LAUNCH_AGENT_LABEL}`);
    expect(test.files.has(PLIST)).toBe(false);
    expect(test.files.has(`${APP}/${LAUNCH_AGENT_LABEL}.plist.kept-by-ava`)).toBe(true);
    expect(test.spawned[0].args.at(-1)).toBe('start');
    expect(test.login).toEqual([true]);
    expect(test.host.current()).toMatchObject({ kind: 'running' });
    expect(hostLine(test.host.current())).toBe('Ava Brain: running');

    // Next start: the command is remembered, the plist stays aside
    await test.host.stop();
    await test.host.start();
    expect(test.spawned).toHaveLength(2);
  });

  it('never starts a second Ava Brain while one answers', async () => {
    const test = setup({ answers: true, loaded: false });
    await test.host.start();
    expect(test.spawned).toEqual([]);
    expect(test.host.current()).toEqual({ kind: 'elsewhere' });
    // When that one goes, the app runs it
    test.setAnswers(false);
    test.timers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(test.spawned).toHaveLength(1);
  });

  it('starts it again when it stops, and gives up after five stops in two minutes', async () => {
    const test = setup();
    await test.host.start();
    for (let index = 1; index < CRASHES_MAX; index += 1) {
      test.children.at(-1)!.exit();
      expect(test.host.current().kind).toBe('restarting');
      test.timers.shift()!();
      await Promise.resolve();
      await Promise.resolve();
      test.tick(1000);
    }
    expect(test.spawned).toHaveLength(CRASHES_MAX);
    test.children.at(-1)!.exit();
    expect(test.host.current().kind).toBe('failed');
    // His click starts it again
    await test.host.restart();
    expect(test.spawned).toHaveLength(CRASHES_MAX + 1);
  });

  it('stops Ava Brain with the app, and does not start it again', async () => {
    const test = setup();
    await test.host.start();
    await test.host.stop();
    expect(test.children[0].killed).toEqual(['SIGTERM']);
    expect(test.timers).toEqual([]);
  });

  it('gives Ava Brain back to the LaunchAgent, and takes it again on his click', async () => {
    const test = setup();
    await test.host.start();
    await test.host.giveBack();
    expect(test.files.has(PLIST)).toBe(true);
    expect(test.calls.at(-1)).toBe(`/bin/launchctl bootstrap gui/501 ${PLIST}`);
    expect(test.host.current()).toEqual({ kind: 'launchagent' });
    // The app's next start leaves it to the LaunchAgent
    const spawned = test.spawned.length;
    await test.host.start();
    expect(test.spawned).toHaveLength(spawned);
    await test.host.takeBack();
    expect(test.files.has(PLIST)).toBe(false);
    expect(test.spawned).toHaveLength(spawned + 1);
  });

  it('runs the Ava Brain inside Ava.app, and still puts the LaunchAgent aside', async () => {
    const bundled: BrainCommand = {
      program: '/Applications/Ava.app/Contents/MacOS/Ava',
      args: ['/Applications/Ava.app/Contents/Resources/brain/dist/nex-brain.mjs', 'start'],
      cwd: '/Applications/Ava.app/Contents/Resources/brain',
      env: { ELECTRON_RUN_AS_NODE: '1' },
      log: null,
    };
    const test = setup({ bundled });
    await test.host.start();
    expect(test.spawned).toEqual([bundled]);
    expect(test.files.has(PLIST)).toBe(false);
    expect(test.calls).toContain(`/bin/launchctl bootout gui/501/${LAUNCH_AGENT_LABEL}`);
    expect(test.login).toEqual([true]);

    // A Mac with no LaunchAgent at all starts it too
    const fresh = setup({ bundled, plist: false, loaded: false });
    await fresh.host.start();
    expect(fresh.spawned).toEqual([bundled]);
  });

  it('says plainly when Ava Brain is not installed', async () => {
    const test = setup({ plist: false, loaded: false });
    await test.host.start();
    expect(test.host.current()).toMatchObject({ kind: 'missing' });
    expect(test.spawned).toEqual([]);
    expect(test.login).toEqual([]);
  });

  it('starts one Ava Brain when a launch and his Restart overlap', async () => {
    const test = setup();
    await test.host.start();
    test.children[0].exit();
    // The backoff's launch is looking at the port when he clicks Restart
    const open = test.holdCheck();
    test.timers.shift()!();
    const restart = test.host.restart();
    open();
    await restart;
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(test.spawned).toHaveLength(2);
  });

  it('starts nothing after the app quits while it looked at the port', async () => {
    const test = setup();
    const open = test.holdCheck();
    const starting = test.host.start();
    await new Promise(resolve => setTimeout(resolve, 0));
    await test.host.stop();
    open();
    await starting;
    expect(test.spawned).toEqual([]);
  });

  it('says so when its program is gone, rather than showing it running', async () => {
    const test = setup();
    await test.host.start();
    test.children[0].fail(new Error('spawn /brain/ava-brain ENOENT'));
    expect(test.host.current()).toMatchObject({ kind: 'failed' });
    expect(test.timers).toEqual([]);
  });

  it('uses a plist installed again over the command kept before', async () => {
    const test = setup();
    await test.host.start();
    await test.host.stop();
    // He ran the installer again: a new plist is there
    test.files.set(PLIST, '<plist/>');
    await test.host.start();
    expect(test.files.has(PLIST)).toBe(false);
    expect(test.spawned).toHaveLength(2);
  });

  it('keeps Ava Brain in the app when the LaunchAgent does not start', async () => {
    const test = setup({ bootstrapFails: true });
    await test.host.start();
    await test.host.giveBack();
    expect(test.spawned).toHaveLength(2);
    expect(JSON.parse(test.files.get(`${APP}/brain-host.json`)!).mode).toBe('app');
  });

  it('starts nothing again when the app quits during a Restart', async () => {
    const test = setup();
    await test.host.start();
    const restart = test.host.restart();
    await test.host.close();
    await restart;
    expect(test.spawned).toHaveLength(1);
  });

  it('says the LaunchAgent did not start while Ava Brain runs on in the app', async () => {
    const test = setup({ bootstrapFails: true });
    await test.host.start();
    await test.host.giveBack();
    expect(test.host.current()).toMatchObject({ kind: 'running', notice: expect.stringContaining('LaunchAgent') });
  });
});
