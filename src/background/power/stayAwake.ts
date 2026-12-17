/**
 * Keeps the computer from sleeping while the extension runs a task (#434), so a long task or one waiting for the
 * user's click is not cut off by the Mac going to sleep. Only the system is held: the screen may still sleep. Held
 * while at least one task runs and let go when the last one ends. The Ava app does the same for work in Ava Brain.
 */

type Power = Pick<typeof chrome.power, 'requestKeepAwake' | 'releaseKeepAwake'>;

export class StayAwake {
  private held = false;

  constructor(private readonly power: Power | undefined = globalThis.chrome?.power) {
    // A service worker that started again holds nothing: a hold from before it stopped is let go
    try {
      this.power?.releaseKeepAwake();
    } catch {
      // No power permission: nothing to let go
    }
  }

  /** How many tasks run now. */
  set(running: number): void {
    if (!this.power) return;
    try {
      if (running > 0 && !this.held) {
        this.power.requestKeepAwake('system');
        this.held = true;
      } else if (running <= 0 && this.held) {
        this.power.releaseKeepAwake();
        this.held = false;
      }
    } catch {
      // The browser refused: tasks still run, the computer may sleep as usual
    }
  }

  get holding(): boolean {
    return this.held;
  }
}

export const stayAwake = new StayAwake();
