import { readFile, writeFile } from 'node:fs/promises';
import { KEEPALIVE_PLIST } from './watch';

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
      // Only a packaged Ava has the watcher's plist inside it
      packaged: boolean;
    },
  ) {}

  async wanted(): Promise<boolean> {
    const text = await readFile(this.deps.file, 'utf8').catch(() => null);
    if (!text) return true;
    try {
      return (JSON.parse(text) as { on?: unknown }).on !== false;
    } catch {
      return true;
    }
  }

  /** Puts macOS in line with his choice. Never throws: a login item macOS refuses shows in the view instead. */
  async apply(): Promise<StartupView> {
    const on = await this.wanted();
    try {
      this.deps.items.set({ openAtLogin: on });
      if (this.deps.packaged)
        this.deps.items.set({ type: 'agentService', serviceName: KEEPALIVE_PLIST, openAtLogin: on });
    } catch {
      // Shown by view() as whatever macOS reports
    }
    return this.view(on);
  }

  /**
   * Registers the watcher again (off, then on): what makes macOS run it after Ava.app was replaced on disk, since the
   * old registration then fails to start (keep-running.ts). Only when he wants Ava kept running; never throws.
   */
  async repairWatcher(): Promise<boolean> {
    if (!this.deps.packaged || !(await this.wanted())) return false;
    try {
      this.deps.items.set({ type: 'agentService', serviceName: KEEPALIVE_PLIST, openAtLogin: false });
      this.deps.items.set({ type: 'agentService', serviceName: KEEPALIVE_PLIST, openAtLogin: true });
      return true;
    } catch {
      return false;
    }
  }

  async set(on: boolean): Promise<StartupView> {
    await writeFile(this.deps.file, JSON.stringify({ on }), { mode: 0o600 });
    return this.apply();
  }

  view(on: boolean): StartupView {
    const read = (options?: { type: 'agentService'; serviceName: string }): LoginStatus | 'off' => {
      try {
        const item = this.deps.items.get(options);
        return item.status ?? (item.openAtLogin ? 'enabled' : 'off');
      } catch {
        return 'not-found';
      }
    };
    return {
      on,
      login: on ? read() : 'off',
      watcher: !this.deps.packaged ? null : on ? read({ type: 'agentService', serviceName: KEEPALIVE_PLIST }) : 'off',
    };
  }
}
