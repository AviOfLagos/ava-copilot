import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { openTwin, TwinError } from '@twin';
import type { ImportReport, SeenContact, SeenHandle, TextGenerator, Twin } from '@twin';
import { privateDir } from '../config';
import { fail } from '../errors';
import { refusedPlace } from '../knowledge/sources';
import { SYSTEM_ROOTS } from '../obsidian/paths';

/**
 * The twin inside Ava Brain (docs/twin/architecture.md, "Hosts"). The twin is its own package with its own database
 * (`twin/twin.db` in Ava Brain's folder); this is the little a host adds: where the file is, which places on the Mac
 * may be read, Ava's model as the twin's writer, Ava's People as one of its sources, and the Downloads watch.
 *
 * Nothing here logs a name, a number or a message, and nothing here sends anything to anyone.
 */

/** Ava's model, as the twin may use it. The twin asks for it at each draft, so a change in Settings is picked up. */
export interface TwinWriter {
  kind(): 'none' | 'local' | 'cloud';
  write(prompt: { system: string; user: string }, signal?: AbortSignal): Promise<string>;
}

/** A person as Ava already has them (her People). */
export interface HostPerson {
  id: string;
  name: string;
  contacts: string[];
}

export interface TwinServiceDeps {
  // Ava Brain's data folder
  dir: string;
  home?: string;
  // System folders never read (tests narrow it: their temporary folders are under /private)
  systemRoots?: string[];
  now: () => number;
  random?: () => number;
  writer?: TwinWriter;
  people?: () => HostPerson[];
  warn?: (message: string) => void;
  // ':memory:' in tests that want no file
  file?: string;
}

// Exports as the apps name them, in Downloads: "WhatsApp Chat - <name>.zip", "instagram-<name>.zip", "contacts.vcf"
const EXPORT_NAME = /^(?:whatsapp chat|_chat|instagram-|contacts?)[^/]*\.(?:zip|txt|vcf)$|\.vcf$/i;
const DOWNLOADS_EVERY_MS = 5 * 60_000;
// An export older than this was not just made for the twin
const DOWNLOADS_FRESH_MS = 30 * 24 * 60 * 60_000;
const SEEN_MAX = 500;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[\d\s().-]{7,24}$/;

/** One of Ava's People as a contact card: their name, and the addresses and numbers Ava has for them. */
export function cardOf(person: HostPerson): SeenContact | null {
  const handles: SeenHandle[] = [];
  for (const contact of person.contacts) {
    const value = contact.trim();
    if (EMAIL.test(value)) handles.push({ platform: 'ava', kind: 'email', value });
    else if (PHONE.test(value) && value.replace(/\D/g, '').length >= 7) {
      handles.push({ platform: 'ava', kind: 'phone', value });
    }
  }
  const name = person.name.trim();
  if (!name && !handles.length) return null;
  return { platform: 'ava', name: name || undefined, handles, hostId: person.id };
}

/** A person as Ava Brain's copy of his data has them: the name, and the "Contacts:" line the import wrote. */
export function hostPerson(item: { id: string; title: string; text: string }): HostPerson {
  const line = item.text.split('\n').find(each => each.startsWith('Contacts: '));
  return {
    id: item.id,
    name: item.title,
    contacts: line ? line.slice('Contacts: '.length).split(', ').filter(Boolean) : [],
  };
}

export class TwinService {
  private opened: Twin | null = null;
  private readonly home: string;
  private readonly folder: string;
  private peopleMark = '';
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;

  constructor(private readonly deps: TwinServiceDeps) {
    this.home = deps.home ?? homedir();
    this.folder = join(deps.dir, 'twin');
  }

  /** The twin, opened at first use: an Ava Brain nobody asked about the twin makes no file. */
  get twin(): Twin {
    if (this.opened) return this.opened;
    const file = this.deps.file ?? join(privateDir(this.folder), 'twin.db');
    this.opened = openTwin({
      file,
      now: this.deps.now,
      random: this.deps.random,
      generator: () => this.generator(),
    });
    return this.opened;
  }

  on(): boolean {
    return this.twin.settings.get().enabled;
  }

  writer(): 'none' | 'local' | 'cloud' {
    return this.deps.writer?.kind() ?? 'none';
  }

  private generator(): TextGenerator | null {
    const writer = this.deps.writer;
    const kind = writer?.kind() ?? 'none';
    if (!writer || kind === 'none') return null;
    return { local: kind === 'local', write: (prompt, signal) => writer.write(prompt, signal) };
  }

  /** A file, a zip or a folder he chose, resolved and allowed: never the system, ~/Library, or anything hidden. */
  private async place(path: string): Promise<string> {
    if (!isAbsolute(path)) fail('invalid', 'Choose the file or folder again.');
    const real = await realpath(resolve(path)).catch(() => null);
    if (!real) fail('not_found', 'That file or folder is not there any more.');
    const info = await stat(real).catch(() => null);
    if (!info) fail('not_found', 'That file or folder is not there any more.');
    const realHome = await realpath(resolve(this.home)).catch(() => resolve(this.home));
    const refused = refusedPlace(
      real,
      realHome,
      info.isDirectory() ? 'folder' : 'file',
      this.deps.systemRoots ?? SYSTEM_ROOTS,
    );
    if (refused) fail('invalid', refused);
    return real;
  }

  /**
   * Reads an export he chose. null: the twin could not tell which side of the chats is him, and the page asks his
   * name as that app shows it.
   */
  async addSource(path: string, kind?: string): Promise<ImportReport | null> {
    const real = await this.place(path);
    try {
      const report = await this.twin.sources.add(real, { kind });
      // Every chat in it needed his name: the same question, not a list of failures
      if (!report.imported.length && report.failed.length && report.failed.every(each => each.code === 'needs_name')) {
        return null;
      }
      return report;
    } catch (error) {
      if (error instanceof TwinError && error.code === 'needs_name') return null;
      throw error;
    }
  }

  /** Ava's People, given to the twin as one source when they changed. Only while the twin is on. */
  syncPeople(): void {
    if (!this.deps.people || !this.on()) return;
    let people: HostPerson[];
    try {
      people = this.deps.people();
    } catch {
      return;
    }
    const mark = `${people.length}:${people.map(person => `${person.id}\n${person.name}\n${person.contacts.join(',')}`).join('\n').length}`;
    if (mark === this.peopleMark) return;
    const cards = people.map(cardOf).filter((card): card is SeenContact => card !== null);
    if (cards.length) this.twin.sources.addPeople({ kind: 'ava_people', label: 'Ava’s People' }, cards);
    this.peopleMark = mark;
  }

  /** The Downloads watch: only ever reads while he has both the twin and "watch Downloads" on. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.scanDownloads(), DOWNLOADS_EVERY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.opened?.close();
    this.opened = null;
  }

  private seenFile(): string {
    return join(this.folder, 'downloads-seen.json');
  }

  private seen(): string[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.seenFile(), 'utf8'));
      return Array.isArray(parsed) ? parsed.filter((each): each is string => typeof each === 'string') : [];
    } catch {
      return [];
    }
  }

  /**
   * New exports in ~/Downloads, read once each. Returns how many were read. Only names the apps give their exports
   * are looked at, and a file is remembered by its size and time, never by its name.
   */
  async scanDownloads(): Promise<number> {
    if (this.scanning) return 0;
    // Before the twin was ever opened there is no setting to have turned on
    if (!this.opened && this.deps.file === undefined && !existsSync(join(this.folder, 'twin.db'))) return 0;
    const settings = this.twin.settings.get();
    if (!settings.enabled || !settings.autoImport) return 0;
    this.scanning = true;
    let read = 0;
    try {
      const folder = join(this.home, 'Downloads');
      const names = await readdir(folder).catch(() => [] as string[]);
      const seen = this.seen();
      const known = new Set(seen);
      const now = this.deps.now();
      for (const name of names) {
        if (name.startsWith('.') || !EXPORT_NAME.test(name)) continue;
        const path = join(folder, name);
        const info = await stat(path).catch(() => null);
        if (!info?.isFile() || now - info.mtimeMs > DOWNLOADS_FRESH_MS) continue;
        const mark = `${info.size}:${Math.round(info.mtimeMs)}`;
        if (known.has(mark)) continue;
        known.add(mark);
        seen.push(mark);
        try {
          if (!(await this.twin.sources.detect(path))) continue;
          const report = await this.addSource(path);
          if (report?.imported.length) read += 1;
          else this.deps.warn?.('An export in Downloads could not be read by the twin.');
        } catch {
          this.deps.warn?.('An export in Downloads could not be read by the twin.');
        }
      }
      if (seen.length) {
        privateDir(this.folder);
        writeFileSync(this.seenFile(), JSON.stringify(seen.slice(-SEEN_MAX)), { mode: 0o600 });
      }
    } finally {
      this.scanning = false;
    }
    return read;
  }
}
