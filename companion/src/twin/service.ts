import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { openTwin, TwinError } from '@twin';
import type { ImportReport, SeenContact, SeenHandle, Settings, TextGenerator, Twin } from '@twin';
import { privateDir } from '../config';
import { fail } from '../errors';
import { protectedWhy } from '../security/paths';
import type { BlockedReport } from '../security/paths';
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
  // A refused protected place goes to his permission log
  blocked?: BlockedReport;
  // ':memory:' in tests that want no file
  file?: string;
}

// Exports as the apps name them, in Downloads: "WhatsApp Chat - <name>.zip", "instagram-<name>.zip", "facebook-<name>.zip", "contacts.vcf"
// Meta's exports come as a zip only: a text file that happens to start "facebook-" is not one
const EXPORT_NAME =
  /^(?:(?:whatsapp chat|_chat|contacts?)[^/]*\.(?:zip|txt|vcf)|(?:instagram|facebook)-[^/]*\.zip)$|\.vcf$/i;
const DOWNLOADS_EVERY_MS = 5 * 60_000;
// An export older than this was not just made for the twin
const DOWNLOADS_FRESH_MS = 30 * 24 * 60 * 60_000;
const SEEN_MAX = 500;

/** Ava's People, as a source in the twin. */
export const HOST_PEOPLE_KIND = 'ava_people';
const OFF = 'The twin is off. Turn it on first.';
const UNREAD = 'An export in Downloads could not be read by the twin.';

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
  private stopped = false;
  // Reads and deletes take turns (see `alone`)
  private queue: Promise<unknown> = Promise.resolve();
  // Downloads exports that could not tell which side is him: read again once he gives his name
  private readonly unnamed = new Set<string>();

  constructor(private readonly deps: TwinServiceDeps) {
    this.home = deps.home ?? homedir();
    this.folder = join(deps.dir, 'twin');
  }

  /** The twin, opened at first use: an Ava Brain nobody asked about the twin makes no file. */
  get twin(): Twin {
    if (this.opened) return this.opened;
    // Closed for good: something that was still waiting its turn does not open the file again
    if (this.stopped) fail('invalid', 'Ava Brain is closing.');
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
    return {
      local: kind === 'local',
      write: (prompt, signal) => {
        // The twin chose what to show by `kind`. A model changed in Settings since then gets none of it
        if (writer.kind() !== kind) throw new Error('The model changed while the draft was being written.');
        return writer.write(prompt, signal);
      },
    };
  }

  /**
   * One at a time. Reading an export takes a while and only writes at its end, so "Delete everything" or "off"
   * clicked meanwhile waits for it and then runs: nothing is written after a delete, or while off.
   */
  private alone<T>(run: () => Promise<T> | T): Promise<T> {
    return this.inTurn(run);
  }

  /** The same turn-taking, for a route whose work is written at its end (a draft, a quiz round). */
  inTurn<T>(run: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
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
    const why = protectedWhy(real, { home: realHome });
    if (why) {
      this.deps.blocked?.('twin', real, why);
      fail('forbidden', `This is ${why}, so Ava does not read it.`);
    }
    return real;
  }

  /**
   * Reads an export he chose. null: the twin could not tell which side of the chats is him, and the page asks his
   * name as that app shows it.
   */
  addSource(path: string, kind?: string): Promise<ImportReport | null> {
    return this.alone(() => this.read(path, kind));
  }

  private async read(path: string, kind?: string, watched = false): Promise<ImportReport | null> {
    const real = await this.place(path);
    // Asked again here: it may have been turned off while this waited its turn
    const settings = this.twin.settings.get();
    if (!settings.enabled || (watched && !settings.autoImport)) fail('invalid', OFF);
    // Downloads: only a file that is one of the exports it knows is read at all
    if (watched && !(await this.twin.sources.detect(real)))
      return { imported: [], failed: [], linked: 0, questions: 0, version: null };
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

  /** Removes one source. Removing Ava's People is a choice that stays: they are not read again by themselves. */
  removeSource(id: number): void {
    const twin = this.twin;
    const source = twin.sources.list().find(each => each.id === id);
    twin.sources.remove(id);
    if (source?.kind === HOST_PEOPLE_KIND) {
      twin.settings.set({ hostPeople: false });
      this.peopleMark = '';
    }
  }

  /**
   * His settings. Turning the twin off waits for a read in flight; Ava's People switched off are removed from the
   * twin, and switched on are read now; a name he gave is tried on the Downloads exports that needed one.
   */
  async setSettings(patch: Partial<Settings>): Promise<Settings> {
    const before = this.twin.settings.get();
    const after =
      patch.enabled === false ? await this.alone(() => this.twin.settings.set(patch)) : this.twin.settings.set(patch);
    if (before.hostPeople !== after.hostPeople) {
      this.peopleMark = '';
      if (after.hostPeople) this.syncPeople();
      else
        for (const source of this.twin.sources.list())
          if (source.kind === HOST_PEOPLE_KIND) this.twin.sources.remove(source.id);
    }
    const named = after.myNames.length > before.myNames.length && this.unnamed.size > 0;
    if (named) this.unsee(this.unnamed);
    // Turning the watch on reads Downloads now, not in five minutes
    if (after.enabled && after.autoImport && (named || !(before.enabled && before.autoImport))) {
      void this.scanDownloads();
    }
    return after;
  }

  /** Everything the twin holds, and what Ava Brain kept beside it. An import in flight finishes first, then goes too. */
  forgetEverything(): Promise<void> {
    return this.alone(() => {
      this.twin.forget.everything();
      rmSync(this.seenFile(), { force: true });
      this.unnamed.clear();
      this.peopleMark = '';
    });
  }

  /** Ava's People, given to the twin as one source when they changed. Only while the twin is on and he kept them. */
  syncPeople(): void {
    if (!this.deps.people) return;
    const settings = this.twin.settings.get();
    if (!settings.enabled || !settings.hostPeople) return;
    let people: HostPerson[];
    try {
      people = this.deps.people();
    } catch {
      return;
    }
    const mark = `${people.length}:${people.map(person => `${person.id}\n${person.name}\n${person.contacts.join(',')}`).join('\n').length}`;
    if (mark === this.peopleMark) return;
    const cards = people.map(cardOf).filter((card): card is SeenContact => card !== null);
    if (cards.length) this.twin.sources.addPeople({ kind: HOST_PEOPLE_KIND, label: 'Ava’s People' }, cards);
    this.peopleMark = mark;
  }

  /** The Downloads watch: only ever reads while he has both the twin and "watch Downloads" on. */
  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => void this.scanDownloads(), DOWNLOADS_EVERY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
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

  private unsee(marks: Set<string>): void {
    try {
      const left = this.seen().filter(mark => !marks.has(mark));
      writeFileSync(this.seenFile(), JSON.stringify(left), { mode: 0o600 });
    } catch {
      // Not written: those files are simply not read again by themselves
    }
    marks.clear();
  }

  /**
   * New exports in ~/Downloads, read once each. Returns how many were read. Only names the apps give their exports
   * are looked at, and a file is remembered by its size and time, never by its name. It never throws: this runs
   * on a timer, where a database that cannot be opened must not take Ava Brain down with it.
   */
  async scanDownloads(): Promise<number> {
    if (this.scanning || this.stopped) return 0;
    this.scanning = true;
    try {
      return await this.scan();
    } catch {
      this.deps.warn?.('The twin could not look in Downloads.');
      return 0;
    } finally {
      this.scanning = false;
    }
  }

  private watching(): boolean {
    if (this.stopped) return false;
    const settings = this.twin.settings.get();
    return settings.enabled && settings.autoImport;
  }

  private async scan(): Promise<number> {
    // Before the twin was ever opened there is no setting to have turned on
    if (!this.opened && this.deps.file === undefined && !existsSync(join(this.folder, 'twin.db'))) return 0;
    if (!this.watching()) return 0;
    let read = 0;
    const folder = join(this.home, 'Downloads');
    const names = await readdir(folder).catch(() => [] as string[]);
    const seen = this.seen();
    const known = new Set(seen);
    const now = this.deps.now();
    for (const name of names) {
      if (name.startsWith('.') || !EXPORT_NAME.test(name)) continue;
      const path = join(folder, name);
      // The file itself, never where a link points: a link in Downloads could lead anywhere
      const info = await lstat(path).catch(() => null);
      if (!info?.isFile() || now - info.mtimeMs > DOWNLOADS_FRESH_MS) continue;
      const mark = `${info.size}:${Math.round(info.mtimeMs)}`;
      if (known.has(mark)) continue;
      // Switched off, or everything deleted, while the last file was being read: nothing more is
      if (!this.watching()) break;
      known.add(mark);
      seen.push(mark);
      try {
        const report = await this.alone(() => this.read(path, undefined, true));
        if (report === null) {
          this.unnamed.add(mark);
          this.deps.warn?.('An export in Downloads needs your name as that app shows it: add it on the Twin page.');
        } else if (report.imported.length) read += 1;
        else if (report.failed.length) this.deps.warn?.(UNREAD);
      } catch {
        this.deps.warn?.(UNREAD);
      }
    }
    if (seen.length && this.watching()) {
      privateDir(this.folder);
      writeFileSync(this.seenFile(), JSON.stringify(seen.slice(-SEEN_MAX)), { mode: 0o600 });
    }
    return read;
  }
}
