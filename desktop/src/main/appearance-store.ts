import { normalizeAppearance } from '@appearance';
import type { AppearanceSettingsConfig } from '@appearance';
import { readDurable, writeDurable } from './durable';

/**
 * The appearance record (docs/appearance.md), kept in the app's own folder until the app and the extension share
 * one store (D7). Same fields, same values, same repair on read as the extension's.
 */
export class AppearanceStore {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  async get(): Promise<AppearanceSettingsConfig> {
    // An unreadable file is set aside (durable.ts), so the next change does not write over what he had
    return normalizeAppearance((await readDurable(this.path)).value);
  }

  /** Writes one after another, so two quick clicks never read the same old record. */
  update(changes: Partial<AppearanceSettingsConfig>): Promise<AppearanceSettingsConfig> {
    const next = this.writes.then(async () => {
      const record = normalizeAppearance({ ...(await this.get()), ...changes });
      await writeDurable(this.path, record);
      return record;
    });
    this.writes = next.catch(() => undefined);
    return next;
  }
}
