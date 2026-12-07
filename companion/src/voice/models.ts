import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { downloadBytes } from '@voice-catalog';
import type { CatalogComponent } from '@voice-catalog';
import { LISTEN_MODEL_IDS, VOICE_MODEL_IDS } from '@protocol';
import type { ListenModelStatusWire, VoiceModelId } from '@protocol';
import { fail } from '../errors';
import { APP_VOICE_CATALOG } from './catalog';
import type { AppVoiceCatalog } from './catalog';

/**
 * The speech models Ava writes his words down with on this Mac (docs/desktop-voice.md, V2): the extension's own pinned
 * files (exact revisions, SHA-256 sums), fetched once when he clicks, checked file by file, and kept in Ava Brain's
 * data folder. Nothing is fetched until he asks, and only from the catalog's addresses.
 */

export const LISTEN_MODELS = LISTEN_MODEL_IDS;
export type ListenModelId = (typeof LISTEN_MODEL_IDS)[number];
// Every model kept here: the listening ones and Ava's natural voice (Kokoro)
type ModelId = VoiceModelId;

// downloading: how far, while it downloads; error: the last download that failed, in plain words
export type ListenModelStatus = ListenModelStatusWire;

// Written after every file of a component was checked: the sums it was checked against
const DONE_FILE = '.checked.json';

const sumsOf = (component: CatalogComponent) => component.files.map(file => `${file.path}:${file.sha256}`).join('\n');

export class ListenModels {
  private readonly downloads = new Map<ModelId, { done: number; total: number }>();
  private readonly errors = new Map<ModelId, string>();
  private readonly installed = new Map<ModelId, boolean>();

  constructor(
    private readonly deps: {
      // <data folder>/voice-models
      dir: string;
      fetch: typeof fetch;
      catalog?: AppVoiceCatalog;
    },
  ) {}

  private get catalog(): AppVoiceCatalog {
    return this.deps.catalog ?? APP_VOICE_CATALOG;
  }

  /** The folder transformers.js reads, one folder per model. */
  get dir(): string {
    return this.deps.dir;
  }

  async isInstalled(id: ModelId): Promise<boolean> {
    const known = this.installed.get(id);
    if (known !== undefined) return known;
    const done = await readFile(join(this.deps.dir, id, DONE_FILE), 'utf8').catch(() => null);
    const ok = done !== null && done === JSON.stringify({ sums: sumsOf(this.catalog[id]) });
    this.installed.set(id, ok);
    return ok;
  }

  async status(): Promise<ListenModelStatus[]> {
    return Promise.all(
      VOICE_MODEL_IDS.map(async id => ({
        id,
        bytes: downloadBytes(this.catalog[id]),
        installed: await this.isInstalled(id),
        downloading: this.downloads.get(id) ?? null,
        error: this.errors.get(id) ?? null,
      })),
    );
  }

  /**
   * His click: fetches the model's files in the background. Returns at once; `status` shows how far it is. A second
   * click while it runs, or once it is there, changes nothing.
   */
  async download(id: ModelId): Promise<void> {
    if (this.downloads.has(id)) return;
    const component = this.catalog[id];
    const progress = { done: 0, total: downloadBytes(component) };
    // Marked before anything is awaited, so a double click starts one download, not two writing the same folder
    this.downloads.set(id, progress);
    if (await this.isInstalled(id)) {
      this.downloads.delete(id);
      return;
    }
    this.errors.delete(id);
    void this.fetchAll(id, component, progress)
      .then(() => this.installed.set(id, true))
      .catch(async error => {
        this.errors.set(id, plainDownloadError(error));
        // A half model is no model: it is fetched again whole next time
        await rm(join(this.deps.dir, id), { recursive: true, force: true }).catch(() => undefined);
      })
      .finally(() => this.downloads.delete(id));
  }

  private async fetchAll(
    id: ModelId,
    component: CatalogComponent,
    progress: { done: number; total: number },
  ): Promise<void> {
    const root = join(this.deps.dir, id);
    await rm(root, { recursive: true, force: true });
    for (const file of component.files) {
      const target = resolve(root, file.path);
      // The catalog is pinned in code, but a path never leaves the model's folder
      if (relative(root, target).startsWith('..')) fail('invalid', 'A model file is outside its folder.');
      await mkdir(dirname(target), { recursive: true });
      const response = await this.deps.fetch(file.url, { redirect: 'follow' });
      if (!response.ok || !response.body) fail('unavailable', `The model's host answered ${response.status}.`);
      const hash = createHash('sha256');
      let bytes = 0;
      const partial = `${target}.part`;
      const counted = Readable.fromWeb(response.body as never).on('data', (chunk: Buffer) => {
        hash.update(chunk);
        bytes += chunk.length;
        progress.done += chunk.length;
        if (bytes > file.bytes) counted.destroy(new Error('The model file is bigger than it should be.'));
      });
      await pipeline(counted, createWriteStream(partial));
      if (bytes !== file.bytes || hash.digest('hex') !== file.sha256) {
        fail('invalid', 'A model file did not match its checksum, so it was not kept.');
      }
      await rename(partial, target);
    }
    await writeFile(join(root, DONE_FILE), JSON.stringify({ sums: sumsOf(component) }));
  }

  /** Forgets a model and its files. */
  async remove(id: ModelId): Promise<void> {
    if (this.downloads.has(id)) fail('invalid', 'It is still downloading.');
    await rm(join(this.deps.dir, id), { recursive: true, force: true });
    this.installed.set(id, false);
    this.errors.delete(id);
  }
}

function plainDownloadError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/checksum|bigger than/i.test(message)) return message;
  if (/fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(message)) {
    return 'The download stopped: check the connection and try again.';
  }
  return `The download stopped: ${message.slice(0, 160)}`;
}
