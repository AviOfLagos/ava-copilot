import { createHash, randomInt } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { WHATSAPP_SEND_MEDIA_MAX_BYTES } from '@protocol';
import type { WhatsAppFolder, WhatsAppPcFile, WhatsAppSendMediaKind } from '@protocol';
import { fail } from '../errors';
import { inOwnRepository, protectedWhy } from '../security/paths';
import type { BlockedReport } from '../security/paths';
import { setAsideUnreadable } from '../data/set-aside';

/**
 * Files from this Mac for the owner on WhatsApp (#204). Only from folders he added in the WhatsApp settings, never
 * hidden ones or anything outside his home folder, and never through a link. The first file from a folder waits
 * for his "yes" in the chat: code reads that answer, never a model. Paths never leave Ava Brain: the extension
 * gets an id per file it found.
 */

export const FOLDERS_FILE = 'whatsapp-folders.json';
// How deep a search looks under each folder, and how many files it names
const DEPTH = 2;
const FOUND_MAX = 15;
const SCANNED_MAX = 5000;
export const CONFIRM_WAIT_MS = 10 * 60 * 1000;

// The types a file may be sent as, by its extension
const TYPES: Record<string, { mimetype: string; media: WhatsAppSendMediaKind }> = {
  '.pdf': { mimetype: 'application/pdf', media: 'document' },
  '.txt': { mimetype: 'text/plain', media: 'document' },
  '.csv': { mimetype: 'text/csv', media: 'document' },
  '.md': { mimetype: 'text/markdown', media: 'document' },
  '.zip': { mimetype: 'application/zip', media: 'document' },
  '.docx': { mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', media: 'document' },
  '.xlsx': { mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', media: 'document' },
  '.pptx': {
    mimetype: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    media: 'document',
  },
  '.jpg': { mimetype: 'image/jpeg', media: 'image' },
  '.jpeg': { mimetype: 'image/jpeg', media: 'image' },
  '.png': { mimetype: 'image/png', media: 'image' },
  '.webp': { mimetype: 'image/webp', media: 'image' },
  '.mp4': { mimetype: 'video/mp4', media: 'video' },
};

export const typeOfFile = (name: string) => TYPES[extname(name).toLowerCase()] ?? null;

interface SavedFolder {
  // The real path, links resolved
  path: string;
  // He said yes to the first file from it
  confirmed: boolean;
}

export interface PendingFile {
  // The four digits his answer must carry
  code: string;
  fileId: string;
  folder: string;
  name: string;
  chatId: string;
  caption?: string;
  replyTo?: string;
  expiresAt: number;
}

export interface FileToSend {
  path: string;
  name: string;
  folder: string;
  mimetype: string;
  media: WhatsAppSendMediaKind;
}

const isHidden = (segment: string) => segment.startsWith('.');
// Folders of the Mac itself or of apps: never offered, whatever he types
// The Mac's disk ignores case, so neither does this
const NEVER = new Set(['library', 'applications']);
// Files waiting for his yes at once; the oldest goes first
const PENDING_MAX = 5;

// "YES 4821" / "no 4821": the code ties his answer to one question, so a "yes" meant for anything else passes on
const answerOf = (text: string): { yes: boolean; code: string } | null => {
  const match = /^\s*(yes|y|ok|allow|no|n)\s+(\d{4})\s*[.!]*\s*$/iu.exec(text);
  return match ? { yes: !/^n/i.test(match[1]), code: match[2] } : null;
};

export class PcFiles {
  private folders: SavedFolder[] = [];
  // Ids of files found since Ava Brain started: an id is all the extension ever holds
  private readonly found = new Map<string, string>();
  private pending: PendingFile[] = [];

  constructor(
    private readonly dataDir: string,
    private readonly now: () => number = Date.now,
    private readonly home: string = homedir(),
    // A refused protected place goes to his permission log
    private readonly blocked?: BlockedReport,
  ) {
    this.load();
  }

  private file() {
    return join(this.dataDir, FOLDERS_FILE);
  }

  private load(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.file(), 'utf8')) as { folders?: SavedFolder[] };
      this.folders = (parsed.folders ?? []).filter(
        folder => typeof folder?.path === 'string' && typeof folder.confirmed === 'boolean',
      );
    } catch (error) {
      setAsideUnreadable(this.file(), error);
      this.folders = [];
    }
  }

  private save(): void {
    writeFileSync(this.file(), JSON.stringify({ folders: this.folders }), { mode: 0o600 });
  }

  /** "~/Downloads" for a folder under his home. */
  private shown(path: string): string {
    const inside = relative(this.realHome(), path);
    return inside ? `~/${inside.split(sep).join('/')}` : '~';
  }

  private realHome(): string {
    try {
      return realpathSync.native(this.home);
    } catch {
      return this.home;
    }
  }

  list(): WhatsAppFolder[] {
    return this.folders.map(folder => ({ path: this.shown(folder.path), confirmed: folder.confirmed }));
  }

  /** Adds a folder he typed ("~/Downloads"); refused when it is not a plain folder inside his home. */
  add(typed: string): WhatsAppFolder[] {
    const home = this.realHome();
    const expanded = typed.trim().replace(/^~(?=$|\/)/, home);
    if (!expanded.startsWith('/')) fail('invalid', 'Give the whole path, like ~/Downloads.');
    let path: string;
    try {
      path = realpathSync.native(resolve(expanded));
    } catch {
      fail('not_found', 'There is no folder there.');
    }
    if (!statSync(path).isDirectory()) fail('invalid', 'That is a file, not a folder.');
    const inside = relative(home, path);
    if (!inside || inside.startsWith('..') || resolve(home, inside) !== path) {
      fail('invalid', 'Only folders inside your home folder, and not the home folder itself.');
    }
    const segments = inside.split(sep);
    if (segments.some(isHidden) || NEVER.has(segments[0].toLowerCase())) {
      fail('invalid', 'Hidden folders and the Mac’s own folders cannot be shared.');
    }
    const why = protectedWhy(path, { home });
    if (why) {
      this.blocked?.('whatsapp', path, why);
      fail('forbidden', `This is ${why}, so it cannot be shared.`);
    }
    if (!this.folders.some(folder => folder.path === path)) {
      this.folders = [...this.folders, { path, confirmed: false }];
      this.save();
    }
    return this.list();
  }

  remove(shown: string): WhatsAppFolder[] {
    const before = this.folders.length;
    this.folders = this.folders.filter(folder => this.shown(folder.path) !== shown);
    if (this.folders.length !== before) {
      this.save();
      this.pending = this.pending.filter(item => this.shown(item.folder) !== shown);
    }
    return this.list();
  }

  /** Files in his folders whose names hold every word asked for, newest first. */
  find(query: string, sinceHours: number | null): WhatsAppPcFile[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    // Files carry the Mac's own time, so they are aged by it too
    const since = sinceHours ? Date.now() - sinceHours * 3600_000 : 0;
    const files: (WhatsAppPcFile & { path: string })[] = [];
    let scanned = 0;
    const walk = (folder: SavedFolder, dir: string, depth: number) => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) {
        if (isHidden(name) || ++scanned > SCANNED_MAX) continue;
        const path = join(dir, name);
        let info;
        try {
          // A link could lead out of the folder: never followed
          info = lstatSync(path);
        } catch {
          continue;
        }
        if (info.isSymbolicLink()) continue;
        if (info.isDirectory()) {
          // A checkout of Ava's own code inside his folder is never searched (security/paths.ts)
          if (existsSync(join(path, '.git')) && inOwnRepository(path)) continue;
          if (depth < DEPTH) walk(folder, path, depth + 1);
          continue;
        }
        const type = typeOfFile(name);
        if (!info.isFile() || !type || info.size === 0) continue;
        if (info.size > WHATSAPP_SEND_MEDIA_MAX_BYTES[type.media]) continue;
        if (info.mtimeMs < since) continue;
        const lower = name.toLowerCase();
        if (!words.every(word => lower.includes(word))) continue;
        files.push({
          id: '',
          path,
          name,
          folder: this.shown(folder.path),
          size: info.size,
          modifiedAt: Math.round(info.mtimeMs),
        });
      }
    };
    for (const folder of this.folders) if (existsSync(folder.path)) walk(folder, folder.path, 1);
    files.sort((a, b) => b.modifiedAt - a.modifiedAt);
    return files.slice(0, FOUND_MAX).map(({ path, ...file }) => {
      const id = `f_${createHash('sha256').update(path).digest('hex').slice(0, 20)}`;
      this.found.set(id, path);
      return { ...file, id };
    });
  }

  /** A found file, checked again now: still inside one of his folders, a plain file, a type that can go. */
  resolve(fileId: string): FileToSend & { confirmed: boolean } {
    const found = this.found.get(fileId);
    if (!found) fail('not_found', 'That file is not one Ava found just now. Look for it again.');
    let path: string;
    try {
      if (lstatSync(found).isSymbolicLink()) throw new Error('link');
      path = realpathSync.native(found);
    } catch {
      fail('not_found', 'That file is gone.');
    }
    // The innermost shared folder decides: a folder inside a confirmed one still asks for itself
    const folder = this.folders
      .filter(item => path.startsWith(item.path + sep))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (!folder) fail('forbidden', 'That file is not in a folder you allowed.');
    const why = protectedWhy(path, { home: this.home });
    if (why) {
      this.blocked?.('whatsapp', path, why);
      fail('forbidden', 'That file is protected, so Ava does not send it.');
    }
    const name = basename(path);
    const type = typeOfFile(name);
    if (!type) fail('invalid', 'That kind of file cannot be sent.');
    const info = statSync(path);
    if (!info.isFile()) fail('invalid', 'That is not a file.');
    if (info.size > WHATSAPP_SEND_MEDIA_MAX_BYTES[type.media])
      fail('invalid', 'That file is too big to send on WhatsApp.');
    return { path, name, folder: folder.path, ...type, confirmed: folder.confirmed };
  }

  shownFolder(path: string): string {
    return this.shown(path);
  }

  /** A code for the question about a file; hold the file with it once the question went out. */
  newCode(): string {
    let code: string;
    do code = String(randomInt(1000, 10000));
    while (this.pending.some(item => item.code === code));
    return code;
  }

  /** Holds a file until he answers its code; at most PENDING_MAX wait at once. */
  hold(pending: Omit<PendingFile, 'expiresAt'>): void {
    const live = this.pending.filter(item => item.expiresAt >= this.now() && item.code !== pending.code);
    this.pending = [...live, { ...pending, expiresAt: this.now() + CONFIRM_WAIT_MS }].slice(-PENDING_MAX);
  }

  /**
   * His answer to "may I send files from …? reply YES 1234": the file to send now on a yes, 'declined' on a no,
   * null when his words answer no question waiting in this chat (they go on to the extension as usual).
   */
  answer(text: string, chatId: string): PendingFile | 'declined' | null {
    const said = answerOf(text);
    if (!said) return null;
    this.pending = this.pending.filter(item => item.expiresAt >= this.now());
    const pending = this.pending.find(item => item.code === said.code && item.chatId === chatId);
    if (!pending) return null;
    this.pending = this.pending.filter(item => item !== pending);
    if (!said.yes) return 'declined';
    const folder = this.folders.find(item => item.path === pending.folder);
    if (!folder) return 'declined';
    folder.confirmed = true;
    this.save();
    return pending;
  }
}
