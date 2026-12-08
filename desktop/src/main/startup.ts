import { loadDurable, updateDurable } from './durable';
import { KEEPALIVE_PLIST } from './watch';
import type { WatcherAgent } from './watcher-agent';

// Ava opens at login and stays on unless he turned it off (startup.json)
const STARTUP_DEFAULTS = { on: true };

/**
 * Settings › Startup: Ava opens when he logs in, and its watcher opens it again if it stops (unless he chose "Turn Ava
 * off"). On by
 * default (Ava answers WhatsApp for him); his switch turns both off. The choice is kept in the app's own folder.
 */

export type LoginStatus = 'not-registered' | 'enabled' | 'requires-approval' | 'not-found';

export interface StartupView {
  on: boolean;
  // What macOS says about each: the login item, and the watcher (null when run from source, which has no watcher)
  login: LoginStatus | 'off';
  watcher: LoginStatus | 'off' | null;
}

export interface LoginItems {
  set(options: { openAtLogin: boolean; type?: 'agentService'; serviceName?: string }): void;
  get(options?: { type?: 'agentService'; serviceName?: string }): { openAtLogin: boolean; status?: LoginStatus };
}

export class Startup {
  constructor(
    private readonly deps: {
      file: string;
      items: LoginItems;
      // Only a packaged Ava has a watcher
      packaged: boolean;
      // The watcher's plain LaunchAgent (watcher-agent.ts); absent when run from source
      watcher?: Pick<WatcherAgent, 'enable' | 'disable' | 'restart' | 'status'>;
    },
  ) {}

  async wanted(): Promise<boolean> {
    return (await loadDurable(this.deps.file, STARTUP_DEFAULTS)).on !== false;
  }

  /** Puts macOS in line with his choice. Never throws: a login item macOS refuses shows in the view instead. */
  async apply(): Promise<StartupView> {
    const on = await this.wanted();
    try {
      this.deps.items.set({ openAtLogin: on });
    } catch {
      // Shown by view() as whatever macOS reports
    }
    if (this.deps.packaged) {
      // The watcher registered by SMAppService from inside Ava.app (builds before this one) is pinned to the build that
      // registered it, and macOS kills it after every update ("Ava quit unexpectedly"): taken out for good
      try {
        this.deps.items.set({ type: 'agentService', serviceName: KEEPALIVE_PLIST, openAtLogin: false });
      } catch {
        // Never registered on this Mac
      }
      await (on ? this.deps.watcher?.enable() : this.deps.watcher?.disable())?.catch(() => undefined);
    }
    return this.view(on);
  }

  /**
   * Starts the watcher again when its heartbeat went quiet. Only when he wants Ava kept running; never throws. A new
   * build needs nothing: the watcher's plist names Ava.app by path.
   */
  async repairWatcher(): Promise<boolean> {
    if (!this.deps.packaged || !this.deps.watcher || !(await this.wanted())) return false;
    return this.deps.watcher.restart().catch(() => false);
  }

  async set(on: boolean): Promise<StartupView> {
    await updateDurable(this.deps.file, STARTUP_DEFAULTS, { on });
    return this.apply();
  }

  async view(on: boolean): Promise<StartupView> {
    let login: LoginStatus | 'off' = 'off';
    if (on) {
      try {
        const item = this.deps.items.get();
        login = item.status ?? (item.openAtLogin ? 'enabled' : 'off');
      } catch {
        login = 'not-found';
      }
    }
    const watcher =
      !this.deps.packaged || !this.deps.watcher
        ? null
        : on
          ? await this.deps.watcher.status().catch((): LoginStatus => 'not-found')
          : 'off';
    return { on, login, watcher };
  }
}
