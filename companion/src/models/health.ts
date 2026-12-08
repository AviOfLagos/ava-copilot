import type { AssistantModel, DesktopModelHealth } from '@protocol';
import type { Logger } from '../log';
import { checkModel } from './routes';

/**
 * Whether Ava's model still answers (#181): the free list-models call (`checkModel`, `GET …/models`, no tokens
 * spent) at start-up and once a day, so a key that stops working is found before a task fails on it. The result is
 * kept in ava.db and read by Today. Plain code; nothing here asks the model anything.
 */

export const MODEL_HEALTH_SETTING = 'model-health';
// The first check waits for the network after a login, then one a day
export const FIRST_CHECK_MS = 30_000;
export const CHECK_EVERY_MS = 24 * 60 * 60_000;
// A check that found no answer is made again soon: Wi-Fi after a login, or a provider's one-off error, passes
export const RECHECK_MS = [5 * 60_000, 15 * 60_000];

export interface ModelWatchDeps {
  assistant: {
    model(): { model: AssistantModel | null; keySet: boolean };
    modelKey(): Promise<string | null>;
    modelSetAt(): number | null;
  };
  settings: { setting(key: string): string | null; setSetting(key: string, value: string | null): void };
  fetch: typeof fetch;
  log: Logger;
  now: () => number;
}

export class ModelWatch {
  private timer: ReturnType<typeof setTimeout> | null = null;
  // Each start() is a new chain: a check still running from an older one does not schedule another
  private generation = 0;

  constructor(private readonly deps: ModelWatchDeps) {}

  /** Keeps a check's result (his own check in the Models view counts too). Never the provider's words. */
  record(result: { answering: boolean; message: string }): void {
    const { model } = this.deps.assistant.model();
    if (!model) {
      this.deps.settings.setSetting(MODEL_HEALTH_SETTING, null);
      return;
    }
    const health: DesktopModelHealth = {
      answering: result.answering,
      message: result.message.slice(0, 300),
      at: this.deps.now(),
      provider: model.provider.slice(0, 60),
    };
    this.deps.settings.setSetting(MODEL_HEALTH_SETTING, JSON.stringify(health));
  }

  /** Asks the model's address for its list now, and keeps what it said. */
  async check(): Promise<DesktopModelHealth | null> {
    const { model } = this.deps.assistant.model();
    if (!model) {
      this.record({ answering: false, message: '' });
      return null;
    }
    const setAt = this.deps.assistant.modelSetAt();
    const result = await checkModel(model, await this.deps.assistant.modelKey(), this.deps.fetch);
    // He changed the model while it was asked: that answer was about the old one
    if (this.deps.assistant.modelSetAt() !== setAt) return this.latest();
    this.record(result);
    if (!result.answering) this.deps.log.warn('Ava’s model did not answer its daily check', { why: result.message });
    return this.latest();
  }

  /** The last check, or null: none yet, no model, or the model changed since (that check was about another). */
  latest(): DesktopModelHealth | null {
    const raw = this.deps.settings.setting(MODEL_HEALTH_SETTING);
    if (!raw) return null;
    try {
      const health = JSON.parse(raw) as DesktopModelHealth;
      const setAt = this.deps.assistant.modelSetAt();
      if (!this.deps.assistant.model().model || (setAt !== null && setAt > health.at)) return null;
      return health;
    } catch {
      return null;
    }
  }

  start(): void {
    this.stop();
    const generation = ++this.generation;
    let misses = 0;
    const run = (wait: number) => {
      this.timer = setTimeout(() => {
        void this.check()
          .then(health => {
            misses = health && !health.answering ? misses + 1 : 0;
          })
          .catch(error => this.deps.log.warn('The model check failed', { error: (error as Error).message }))
          .finally(() => {
            if (generation !== this.generation) return;
            run(misses > 0 && misses <= RECHECK_MS.length ? RECHECK_MS[misses - 1] : CHECK_EVERY_MS);
          });
      }, wait);
      this.timer.unref?.();
    };
    run(FIRST_CHECK_MS);
  }

  stop(): void {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
