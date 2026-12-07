import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { TwinError } from '../types';
import type { SeenContact, SeenConversation, SeenMessage, Settings } from '../types';
import { contacts } from './vcard';
import { openInput } from './input';
import type { ImportInput, Importer } from './input';
import { instagram } from './instagram';
import { messenger } from './messenger';
import { telegram } from './telegram';
import { whatsappExport } from './whatsapp';

/**
 * The importers, and reading one export with whichever of them knows it. A new app is one more importer registered
 * here; nothing else changes (docs/twin/architecture.md, "Import").
 */

export const DETECT_MIN = 0.5;
const FOLDER_CHILDREN_MAX = 500;

export interface Detected {
  kind: string;
  label: string;
  confidence: number;
}

export interface Failed {
  name: string;
  message: string;
  code: TwinError['code'];
}

/** What an importer read, held until it is written in one go. */
export interface Batch {
  importer: Importer;
  name: string;
  path: string;
  stamp: string;
  contacts: SeenContact[];
  conversations: SeenConversation[];
  messages: SeenMessage[];
  me: string[];
}

export class Importers {
  private readonly list: Importer[] = [whatsappExport, instagram, messenger, telegram, contacts];

  register(importer: Importer): void {
    const at = this.list.findIndex(each => each.kind === importer.kind);
    if (at >= 0) this.list[at] = importer;
    else this.list.push(importer);
  }

  kinds(): { kind: string; label: string }[] {
    return this.list.map(importer => ({ kind: importer.kind, label: importer.label }));
  }

  private async pick(input: ImportInput, kind?: string): Promise<{ importer: Importer; confidence: number } | null> {
    if (kind) {
      const importer = this.list.find(each => each.kind === kind);
      if (!importer) throw new TwinError('invalid', 'Ava has no reader for that kind of export.');
      return { importer, confidence: 1 };
    }
    let best: { importer: Importer; confidence: number } | null = null;
    for (const importer of this.list) {
      const confidence = await importer.detect(input).catch(() => 0);
      if (confidence >= DETECT_MIN && (!best || confidence > best.confidence)) best = { importer, confidence };
    }
    return best;
  }

  async detect(path: string): Promise<Detected | null> {
    const input = await openInput(path);
    try {
      const picked = await this.pick(input);
      return picked
        ? { kind: picked.importer.kind, label: picked.importer.label, confidence: picked.confidence }
        : null;
    } finally {
      await input.close();
    }
  }

  /**
   * Reads an export into batches. A file or a zip is one export. A folder may be one export (Instagram's), hold
   * several side by side (chat exports and a contacts file), or hold zips not yet opened: every reader that knows the
   * folder reads it, and each zip in it is read on its own.
   */
  async read(path: string, settings: Settings, kind?: string): Promise<{ batches: Batch[]; failed: Failed[] }> {
    const input = await openInput(path);
    const batches: Batch[] = [];
    const failed: Failed[] = [];
    // A name learned from one export helps the next (a group chat beside a one-to-one chat)
    const known: Settings = { ...settings, myNames: [...settings.myNames] };
    const take = (batch: Batch) => {
      for (const me of batch.me) if (!known.myNames.includes(me)) known.myNames.push(me);
      batches.push(batch);
    };
    const failure = (name: string, error: unknown): Failed =>
      error instanceof TwinError
        ? { name, message: error.message, code: error.code }
        : { name, message: 'It could not be read.', code: 'unreadable' };
    let children: string[] = [];
    try {
      if (input.kind !== 'folder' || kind) {
        const picked = await this.pick(input, kind);
        if (!picked) {
          throw new TwinError(
            'unreadable',
            'Ava does not know this kind of file. It reads WhatsApp chat exports, Instagram, Messenger and Telegram exports (JSON) and contacts files (.vcf).',
          );
        }
        take(await this.readOne(input, picked.importer, known));
        return { batches, failed };
      }
      const knowing: Importer[] = [];
      for (const importer of this.list) {
        if ((await importer.detect(input).catch(() => 0)) >= DETECT_MIN) knowing.push(importer);
      }
      for (const importer of knowing) {
        try {
          take(await this.readOne(input, importer, known));
        } catch (error) {
          failed.push(failure(`${input.name} (${importer.label})`, error));
        }
      }
      const entries = await readdir(path, { withFileTypes: true });
      children = entries
        .filter(entry => !entry.name.startsWith('.'))
        // Folders inside are opened only when the folder itself was not an export (a folder of exports)
        .filter(entry => (entry.isFile() && /\.zip$/i.test(entry.name)) || (entry.isDirectory() && !knowing.length))
        .map(entry => entry.name)
        .sort()
        .slice(0, FOLDER_CHILDREN_MAX);
    } finally {
      await input.close();
    }
    const again: string[] = [];
    const attempt = async (name: string, last: boolean) => {
      const child = await openInput(join(path, name)).catch(() => null);
      if (!child) return;
      try {
        const found = await this.pick(child);
        if (found) take(await this.readOne(child, found.importer, known));
      } catch (error) {
        if (!last && error instanceof TwinError && error.code === 'needs_name') again.push(name);
        else failed.push(failure(name, error));
      } finally {
        await child.close();
      }
    };
    for (const name of children) await attempt(name, false);
    for (const name of again) await attempt(name, true);
    if (!batches.length && !failed.length) {
      throw new TwinError('unreadable', 'No export Ava can read was found in that folder.');
    }
    if (!batches.length && failed.length === 1) {
      throw new TwinError(failed[0].code, failed[0].message);
    }
    return { batches, failed };
  }

  private async readOne(input: ImportInput, importer: Importer, settings: Settings): Promise<Batch> {
    const batch: Batch = {
      importer,
      name: input.name,
      path: input.path,
      stamp: input.stamp,
      contacts: [],
      conversations: [],
      messages: [],
      me: [],
    };
    await importer.read(
      input,
      {
        contact: contact => batch.contacts.push(contact),
        conversation: conversation => batch.conversations.push(conversation),
        message: message => batch.messages.push(message),
        me: name => {
          if (name.trim() && !batch.me.includes(name.trim())) batch.me.push(name.trim());
        },
      },
      settings,
    );
    return batch;
  }
}

export type { Emit, ImportInput, Importer } from './input';
