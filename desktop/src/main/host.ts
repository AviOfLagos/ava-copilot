import { join } from 'node:path';

/**
 * The app hosts Ava Brain (docs/desktop-app.md §7.7, D3): Ava Brain runs as a child process of the app, on the same
 * Node, launcher and data folder as the LaunchAgent (`com.avicopilot.brain`) used, so pairing and WhatsApp carry on.
 * On first run the app reads how the LaunchAgent starts Ava Brain, stops it, and keeps its plist aside (not deleted)
 * so it does not start again at login; "Give Ava Brain back to the LaunchAgent" puts it back. One Ava Brain per Mac:
 * the app never starts one while another answers on the port (a second one could not listen anyway, and fails before
 * WhatsApp starts). A child that stops is started again, waiting longer each time; five stops in two minutes and the
 * app stops trying until his click.
 */

export const LAUNCH_AGENT_LABEL = 'com.avicopilot.brain';
const HOST_FILE = 'brain-host.json';
const KEPT_PLIST = `${LAUNCH_AGENT_LABEL}.plist.kept-by-ava`;
const RESTART_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000];
export const CRASHES_MAX = 5;
export const CRASH_WINDOW_MS = 2 * 60_000;
// launchd's own default before SIGKILL
const STOP_GRACE_MS = 20_000;
export const ELSEWHERE_CHECK_MS = 30_000;

export interface BrainCommand {
  program: string;
  args: string[];
  cwd: string | null;
  env: Record<string, string>;
  log: string | null;
}

export interface HostRecord {
  // 'app': the app runs Ava Brain; 'launchagent': he gave it back
  mode: 'app' | 'launchagent';
  command: BrainCommand | null;
}

export type HostState =
  | { kind: 'starting' }
  // `notice`: something he asked for did not happen, said beside it
  | { kind: 'running'; pid: number; notice?: string }
  | { kind: 'restarting'; inMs: number }
  | { kind: 'failed'; message: string }
  // Another Ava Brain answers (the LaunchAgent, or one started by hand): the app leaves it be
  | { kind: 'elsewhere' }
  | { kind: 'launchagent' }
  | { kind: 'missing'; message: string };

export interface ChildLike {
  pid?: number;
  // Signals the whole process group: the launcher and the node it runs
  kill(signal: NodeJS.Signals): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface HostDeps {
  home: string;
  uid: number;
  // The app's own data folder (Electron's userData)
  appData: string;
  // Ava Brain inside Ava.app (docs/desktop-app.md §7.11), run with Ava's own Node; null when run from source
  bundled?: BrainCommand | null;
  exec: (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;
  spawn: (command: BrainCommand) => ChildLike;
  readFile: (path: string) => Promise<string | null>;
  writeFile: (path: string, text: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  // Ava Brain answers on its port, whoever started it
  answers: () => Promise<boolean>;
  loginItem: (open: boolean) => void;
  onState: (state: HostState) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** How the LaunchAgent's plist (as `plutil -convert json` prints it) starts Ava Brain; null when it does not read. */
export function commandFromPlist(json: string): BrainCommand | null {
  let plist: Record<string, unknown>;
  try {
    plist = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  const args = plist.ProgramArguments;
  if (!Array.isArray(args) || !args.length || !args.every(item => typeof item === 'string')) return null;
  const [program, ...rest] = args as string[];
  if (!program.startsWith('/')) return null;
  const rawEnv = plist.EnvironmentVariables;
  const env: Record<string, string> = {};
  if (rawEnv && typeof rawEnv === 'object') {
    for (const [key, value] of Object.entries(rawEnv)) if (typeof value === 'string') env[key] = value;
  }
  return {
    program,
    args: rest,
    cwd: typeof plist.WorkingDirectory === 'string' ? plist.WorkingDirectory : null,
    env,
    log: typeof plist.StandardOutPath === 'string' ? plist.StandardOutPath : null,
  };
}

export class BrainHost {
  private child: ChildLike | null = null;
  private stopping = false;
  // The app is quitting: nothing starts again, whatever was waiting
  private closed = false;
  private crashes: number[] = [];
  private timer: unknown = null;
  private record: HostRecord | null = null;
  // Each stop or new launch moves this on: a launch that waited on the port check and is no longer current does nothing
  private generation = 0;
  private state: HostState = { kind: 'starting' };
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private readonly deps: HostDeps) {
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.clearTimer = deps.clearTimer ?? (timer => clearTimeout(timer as NodeJS.Timeout));
  }

  current(): HostState {
    return this.state;
  }

  private set(state: HostState): void {
    this.state = state;
    this.deps.onState(state);
  }

  private get plist(): string {
    return join(this.deps.home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
  }

  private get kept(): string {
    return join(this.deps.appData, KEPT_PLIST);
  }

  private get domain(): string {
    return `gui/${this.deps.uid}`;
  }

  private async load(): Promise<HostRecord | null> {
    const text = await this.deps.readFile(join(this.deps.appData, HOST_FILE));
    if (!text) return null;
    try {
      const parsed = JSON.parse(text) as HostRecord;
      return parsed.mode === 'app' || parsed.mode === 'launchagent' ? parsed : null;
    } catch {
      return null;
    }
  }

  private async save(record: HostRecord): Promise<void> {
    this.record = record;
    await this.deps.writeFile(join(this.deps.appData, HOST_FILE), JSON.stringify(record, null, 2));
  }

  private async readPlist(path: string): Promise<BrainCommand | null> {
    const result = await this.deps.exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path]).catch(() => null);
    return result && result.code === 0 ? commandFromPlist(result.stdout) : null;
  }

  /** At the app's start: take Ava Brain over from the LaunchAgent the first time, then run it. */
  async start(): Promise<void> {
    if (this.closed) return;
    this.stopping = false;
    const record = await this.load();
    if (record?.mode === 'launchagent') {
      this.record = record;
      this.set({ kind: 'launchagent' });
      return;
    }
    // The Ava Brain inside Ava.app wins: one app, nothing set up apart (§7.11). Run from source, a plist there now wins
    // over the command kept before (he ran the installer again: a new node or folder)
    const fresh = this.deps.bundled ? null : await this.readPlist(this.plist);
    if (this.deps.bundled) await this.save({ mode: 'app', command: this.deps.bundled });
    else if (fresh) await this.save({ mode: 'app', command: fresh });
    else if (record?.command) this.record = record;
    else {
      this.set({
        kind: 'missing',
        message: 'This copy of Ava has no Ava Brain inside it. Install Ava again from its download.',
      });
      return;
    }
    await this.releaseLaunchAgent();
    this.deps.loginItem(true);
    await this.launch();
  }

  private async loaded(): Promise<boolean> {
    const result = await this.deps
      .exec('/bin/launchctl', ['print', `${this.domain}/${LAUNCH_AGENT_LABEL}`])
      .catch(() => ({ code: 1, stdout: '' }));
    return result.code === 0;
  }

  /** Stops the LaunchAgent's Ava Brain and keeps its plist aside, so it does not come back at login. */
  private async releaseLaunchAgent(): Promise<void> {
    if (await this.loaded()) {
      await this.deps
        .exec('/bin/launchctl', ['bootout', `${this.domain}/${LAUNCH_AGENT_LABEL}`])
        .catch(() => undefined);
      // bootout returns before the job is gone
      for (let tries = 0; tries < 20 && (await this.loaded()); tries += 1) await this.sleep(500);
    }
    if ((await this.deps.readFile(this.plist)) !== null) await this.deps.rename(this.plist, this.kept);
  }

  private clearPending(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  private later(ms: number): void {
    this.clearPending();
    const generation = this.generation;
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (generation === this.generation) void this.launch();
    }, ms);
  }

  private async launch(): Promise<void> {
    const command = this.record?.command;
    if (!command || this.closed || this.stopping || this.child) return;
    this.clearPending();
    const generation = ++this.generation;
    this.set({ kind: 'starting' });
    // One Ava Brain per Mac: one already answering is left be
    const elsewhere = await this.deps.answers();
    // Stopped, restarted or launched again while it looked: this launch is no longer the one
    if (generation !== this.generation || this.closed || this.stopping || this.child) return;
    if (elsewhere) {
      this.set({ kind: 'elsewhere' });
      // Looked at again now and then: when that one stops, the app runs it
      this.later(ELSEWHERE_CHECK_MS);
      return;
    }
    let child: ChildLike;
    try {
      child = this.deps.spawn(command);
    } catch (error) {
      this.set({ kind: 'failed', message: `Ava Brain did not start: ${(error as Error).message}`.slice(0, 200) });
      return;
    }
    this.child = child;
    // No pid: it did not start, and its 'error' says why in a moment
    if (child.pid) this.set({ kind: 'running', pid: child.pid });
    const ended = (error?: Error) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopping) return;
      this.crashed(error);
    };
    child.on('exit', () => ended());
    // A program or folder that is not there any more: Node says so here, not with 'exit'
    child.on('error', error => ended(error));
  }

  private crashed(error?: Error): void {
    const now = this.now();
    this.crashes = [...this.crashes.filter(at => now - at < CRASH_WINDOW_MS), now];
    if (error && /ENOENT|EACCES/.test(error.message)) {
      this.set({
        kind: 'failed',
        message: 'Ava Brain’s program or folder is not there any more. Install Ava again from its download.',
      });
      return;
    }
    if (this.crashes.length >= CRASHES_MAX) {
      this.set({
        kind: 'failed',
        message: 'Ava Brain stopped five times in two minutes. Its log is in ~/Library/Logs/Avi Brain/brain.log.',
      });
      return;
    }
    const inMs = RESTART_DELAYS_MS[Math.min(this.crashes.length - 1, RESTART_DELAYS_MS.length - 1)];
    this.set({ kind: 'restarting', inMs });
    this.later(inMs);
  }

  /** His click: start it again now (after it failed, or to pick up a new build). */
  async restart(): Promise<void> {
    if (this.record?.mode !== 'app' || this.closed) return;
    await this.stop();
    if (this.closed) return;
    this.stopping = false;
    this.crashes = [];
    await this.launch();
  }

  /** The app quits: Ava Brain stops with it, and nothing starts it again. */
  async close(): Promise<void> {
    this.closed = true;
    await this.stop();
  }

  /**
   * Stops the child: SIGTERM to its process group, then waits for the launcher to exit and the port to go quiet (its
   * node may outlive the launcher a moment); SIGKILL to the group after twenty seconds.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.generation += 1;
    this.clearPending();
    const child = this.child;
    if (!child) return;
    const exited = new Promise<void>(resolve => child.on('exit', () => resolve()));
    child.kill('SIGTERM');
    const until = this.now() + STOP_GRACE_MS;
    const done = await Promise.race([exited.then(() => true), this.sleep(STOP_GRACE_MS).then(() => false)]);
    let quiet = done;
    while (quiet && (await this.deps.answers())) {
      if (this.now() >= until) {
        quiet = false;
        break;
      }
      await this.sleep(500);
    }
    if (!quiet) child.kill('SIGKILL');
    if (this.child === child) this.child = null;
  }

  /** His click: the LaunchAgent runs Ava Brain again, as before the app; the app stops taking it over. */
  async giveBack(): Promise<void> {
    if ((await this.deps.readFile(this.kept)) === null && (await this.deps.readFile(this.plist)) === null) {
      this.set({
        kind: 'failed',
        message: 'The LaunchAgent’s file is not here any more, so Ava Brain stays in the app.',
      });
      return;
    }
    if (this.closed) return;
    await this.stop();
    if ((await this.deps.readFile(this.kept)) !== null) await this.deps.rename(this.kept, this.plist);
    const result = await this.deps.exec('/bin/launchctl', ['bootstrap', this.domain, this.plist]).catch(() => ({
      code: 1,
      stdout: '',
    }));
    if (result.code !== 0 && !(await this.loaded())) {
      // It did not take: the app keeps running Ava Brain, rather than leaving none
      await this.releaseLaunchAgent();
      if (this.closed) return;
      this.stopping = false;
      await this.launch();
      const now = this.state;
      const notice = 'The LaunchAgent did not start, so Ava Brain stays in the app.';
      this.set(now.kind === 'running' ? { ...now, notice } : { kind: 'failed', message: notice });
      return;
    }
    await this.save({ mode: 'launchagent', command: this.record?.command ?? null });
    this.deps.loginItem(false);
    this.set({ kind: 'launchagent' });
  }

  /** His click: the app runs Ava Brain again. */
  async takeBack(): Promise<void> {
    await this.save({ mode: 'app', command: this.record?.command ?? null });
    await this.start();
  }
}

/** The tray's line for a state, in plain words. */
export function hostLine(state: HostState): string {
  switch (state.kind) {
    case 'starting':
      return 'Ava Brain: starting…';
    case 'running':
      return state.notice ? `Ava Brain: running. ${state.notice}` : 'Ava Brain: running';
    case 'restarting':
      return `Ava Brain stopped; starting again in ${Math.round(state.inMs / 1000)} s`;
    case 'failed':
      return 'Ava Brain: stopped';
    case 'elsewhere':
      return 'Ava Brain: running outside the app';
    case 'launchagent':
      return 'Ava Brain: run by the LaunchAgent';
    case 'missing':
      return 'Ava Brain: not installed';
  }
}
