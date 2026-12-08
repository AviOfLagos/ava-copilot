import { join } from 'node:path';

/**
 * Ava's watcher as a plain LaunchAgent in ~/Library/LaunchAgents, loaded with launchctl.
 *
 * It used to be registered with SMAppService from the plist inside Ava.app. launchd then pins the job to the code
 * requirement of the build that registered it (its "LWCR"), and for an ad hoc build that is the build's own hash. After
 * each update the pinned requirement no longer matches, so macOS killed the watcher at every start with "Launch
 * Constraint Violation", and showed it as "Ava quit unexpectedly" (the watcher runs Ava's own binary). A plain agent
 * has no pinned requirement, and its plist names /Applications/Ava.app by path, which an update does not change: it is
 * written once and never registered again.
 */

// Its own label, not the SMAppService job's (com.nexprove.ava.keepalive), so launchd never mixes the two up while
// macOS takes the old one away
export const WATCHER_LABEL = 'com.nexprove.ava.watcher';

export type WatcherStatus = 'enabled' | 'not-registered';

export interface WatcherAgentDeps {
  home: string;
  uid: number;
  // The app's own binary (…/Ava.app/Contents/MacOS/Ava), run as plain Node for the watcher
  executable: string;
  exec(command: string, args: string[]): Promise<{ code: number; stdout: string }>;
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The agent's plist: the same text for every build installed at the same path. */
export function watcherPlist(executable: string): string {
  const script = "require(require('path').join(process.execPath, '..', '..', 'Resources', 'app', 'dist', 'watch.cjs'))";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${WATCHER_LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(executable)}</string><string>-e</string><string>${xml(script)}</string></array>
  <key>EnvironmentVariables</key><dict><key>ELECTRON_RUN_AS_NODE</key><string>1</string></dict>
  <key>AssociatedBundleIdentifiers</key><array><string>com.nexprove.ava</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ProcessType</key><string>Background</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
`;
}

export class WatcherAgent {
  constructor(private readonly deps: WatcherAgentDeps) {}

  get plistPath(): string {
    return join(this.deps.home, 'Library', 'LaunchAgents', `${WATCHER_LABEL}.plist`);
  }

  private get target(): string {
    return `gui/${this.deps.uid}/${WATCHER_LABEL}`;
  }

  private async loaded(): Promise<boolean> {
    return (await this.deps.exec('/bin/launchctl', ['print', this.target]).catch(() => ({ code: 1 }))).code === 0;
  }

  /** Writes the plist when it differs and loads it when launchd does not have it; a matching loaded one is left be. */
  async enable(): Promise<void> {
    const text = watcherPlist(this.deps.executable);
    const changed = (await this.deps.readFile(this.plistPath)) !== text;
    if (changed) await this.deps.writeFile(this.plistPath, text);
    if ((await this.loaded()) && !changed) return;
    await this.bootout();
    const result = await this.deps.exec('/bin/launchctl', ['bootstrap', `gui/${this.deps.uid}`, this.plistPath]);
    if (result.code !== 0 && !(await this.loaded())) throw new Error(`launchctl bootstrap exited ${result.code}`);
  }

  // bootout returns before the job is gone (as in host.ts): waited for, up to ten seconds
  private async bootout(): Promise<void> {
    if (!(await this.loaded())) return;
    await this.deps.exec('/bin/launchctl', ['bootout', this.target]).catch(() => undefined);
    for (let tries = 0; tries < 20 && (await this.loaded()); tries += 1) {
      await (this.deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(500);
    }
  }

  async disable(): Promise<void> {
    await this.bootout();
    await this.deps.remove(this.plistPath).catch(() => undefined);
  }

  /** Starts it again now (a watcher whose heartbeat went quiet). */
  async restart(): Promise<boolean> {
    if (!(await this.loaded())) {
      await this.enable();
      return this.loaded();
    }
    return (await this.deps.exec('/bin/launchctl', ['kickstart', '-k', this.target])).code === 0;
  }

  /** Asked only while he wants it on: anything but a loaded job is a watcher that is not there. */
  async status(): Promise<WatcherStatus> {
    return (await this.loaded()) ? 'enabled' : 'not-registered';
  }
}
