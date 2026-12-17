import { createHash } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { PROTECTED_PLACE_NOTE } from '@protocol';
import type { BrainDataItem, KnowledgeSourceView } from '@protocol';
import { fail } from '../errors';
import { SYSTEM_ROOTS, isInside } from '../obsidian/paths';
import type { ProcessRunner } from '../sandbox/process';
import { inOwnRepository, protectedWhy } from '../security/paths';
import type { BlockedReport } from '../security/paths';
import { htmlToText, readCapped } from '../workflows/executors';
import type { DataStore } from '../data/store';
import { FILE_BYTES_MAX, isReadable, readFileWords, splitText, words } from './read';
import type { FileWords } from './read';

/**
 * What he adds to his knowledge in the Ava app (docs/desktop-knowledge-memory.md): files, folders and web links, and
 * `~/Documents/Ava`, always there and watched. Ava Brain reads them itself and keeps them as its own knowledge items
 * (DataStore, `source = 'ava'`, ids `kf:<source>:…`), beside the copy of the extension's knowledge base, so the chat's
 * search_knowledge finds both. Each source says how it stands: reading, kept (how many files), failed and why, missing.
 *
 * A folder is read again when something in it changes (fs.watch) and every few minutes (a missed event); a file is
 * read again only when its size or time changed.
 */

export const DEFAULT_FOLDER = (home: string) => join(home, 'Documents', 'Ava');
// A folder's files read at most, and how deep
export const FOLDER_FILES_MAX = 2000;
export const FOLDER_DEPTH_MAX = 8;
// A web page's bytes read at most
export const LINK_BYTES_MAX = 3 * 1024 * 1024;
// How often every folder is looked at again, in case a change was missed
export const RESCAN_MS = 10 * 60_000;
const SOURCES_MAX = 200;
const SKIPPED_FOLDERS = new Set(['node_modules', 'Library', '__pycache__']);

type Kind = KnowledgeSourceView['kind'];
type State = KnowledgeSourceView['state'];

interface SourceRow {
  id: string;
  kind: Kind;
  target: string;
  builtin: number;
  state: State;
  detail: string;
  files: number;
  items: number;
  added_at: number;
  read_at: number | null;
}

export interface SourcesDeps {
  db: DatabaseSync;
  data: DataStore;
  run: ProcessRunner;
  fetch: typeof fetch;
  now: () => number;
  home?: string;
  // Ava Brain's own folder, never read as knowledge (security/paths.ts)
  dataDir?: string;
  // Tests narrow these (their folders live under /private) and turn watching off
  systemRoots?: string[];
  watch?: boolean;
  newId?: () => string;
  warn?: (message: string) => void;
  // A refused protected place goes to his permission log
  blocked?: BlockedReport;
}

export class KnowledgeSources {
  private readonly home: string;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private rescan: NodeJS.Timeout | null = null;

  constructor(private readonly deps: SourcesDeps) {
    this.home = deps.home ?? homedir();
    deps.db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_sources (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('file', 'folder', 'link')),
        target TEXT NOT NULL UNIQUE,
        builtin INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        files INTEGER NOT NULL DEFAULT 0,
        items INTEGER NOT NULL DEFAULT 0,
        added_at INTEGER NOT NULL,
        read_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS knowledge_files (
        source_id TEXT NOT NULL,
        path TEXT NOT NULL,
        mtime INTEGER NOT NULL,
        size INTEGER NOT NULL,
        error TEXT,
        PRIMARY KEY (source_id, path)
      );
    `);
  }

  /** The default folder listed, everything read once, folders watched. */
  async start(): Promise<void> {
    const target = DEFAULT_FOLDER(this.home);
    const exists = this.deps.db.prepare('SELECT 1 AS yes FROM knowledge_sources WHERE builtin = 1').get();
    if (!exists) {
      this.deps.db
        .prepare(
          `INSERT OR IGNORE INTO knowledge_sources (id, kind, target, builtin, state, added_at) VALUES (?, 'folder', ?, 1, 'reading', ?)`,
        )
        .run('ks-documents', target, this.deps.now());
    }
    for (const row of this.rows()) void this.read(row.id);
    if (this.deps.watch !== false) {
      this.rescan = setInterval(() => {
        for (const row of this.rows()) if (row.kind === 'folder') void this.read(row.id);
      }, RESCAN_MS);
      this.rescan.unref?.();
    }
  }

  stop(): void {
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    if (this.rescan) clearInterval(this.rescan);
    this.rescan = null;
  }

  list(): KnowledgeSourceView[] {
    return this.rows().map(view);
  }

  /** His new source: checked, listed as reading, read in the background. The same place twice is the one source. */
  async add(kind: Kind, input: string, allowProtected = false): Promise<KnowledgeSourceView> {
    const target = kind === 'link' ? checkedLink(input) : await this.checkedPlace(kind, input, allowProtected);
    const same = this.deps.db.prepare('SELECT * FROM knowledge_sources WHERE target = ?').get(target) as
      SourceRow | undefined;
    if (same) {
      void this.read(same.id);
      return view(same);
    }
    if (this.rows().length >= SOURCES_MAX) fail('invalid', 'That is as many as Ava keeps. Remove one first.');
    const id = `ks-${this.deps.newId ? this.deps.newId() : crypto.randomUUID()}`;
    this.deps.db
      .prepare(`INSERT INTO knowledge_sources (id, kind, target, state, added_at) VALUES (?, ?, ?, 'reading', ?)`)
      .run(id, kind, target, this.deps.now());
    void this.read(id);
    return view(this.row(id)!);
  }

  /** Takes a source and what Ava read from it out of his knowledge. The Documents folder stays. */
  remove(id: string): void {
    const row = this.row(id);
    if (!row) fail('not_found', 'That is no longer in your knowledge.');
    if (row.builtin) fail('invalid', 'Your Documents › Ava folder always stays. Take the files out of it instead.');
    this.unwatch(id);
    this.deps.db.prepare('DELETE FROM knowledge_sources WHERE id = ?').run(id);
    this.deps.db.prepare('DELETE FROM knowledge_files WHERE source_id = ?').run(id);
    this.deps.data.removeOwnKnowledge(`kf:${id}:`);
  }

  /** Reads a source again from the start (his click). */
  reread(id: string): Promise<void> {
    if (!this.row(id)) fail('not_found', 'That is no longer in your knowledge.');
    this.deps.db.prepare('DELETE FROM knowledge_files WHERE source_id = ?').run(id);
    return this.read(id);
  }

  /** One source read, after the ones before it (reads never overlap). Settles when done; never throws. */
  read(id: string): Promise<void> {
    const next = this.queue
      .then(() => this.readNow(id))
      .catch(error => {
        this.deps.warn?.(`A knowledge source could not be read: ${(error as Error).message}`);
      });
    this.queue = next;
    return next;
  }

  private async readNow(id: string): Promise<void> {
    const row = this.row(id);
    if (!row) return this.dropRemoved(id);
    this.setState(id, { state: 'reading' });
    try {
      if (row.kind === 'link') await this.readLink(row);
      else if (row.kind === 'file') await this.readOneFile(row);
      else await this.readFolder(row);
    } finally {
      // Removed while it was being read: what the read wrote after the removal goes too
      if (!this.row(id)) this.dropRemoved(id);
    }
  }

  private dropRemoved(id: string): void {
    this.unwatch(id);
    this.deps.db.prepare('DELETE FROM knowledge_files WHERE source_id = ?').run(id);
    this.deps.data.removeOwnKnowledge(`kf:${id}:`);
  }

  private async readLink(row: SourceRow): Promise<void> {
    let got: FileWords;
    let title = row.target;
    try {
      const response = await this.fetchFollowing(row.target);
      if (!response.ok) {
        this.setState(row.id, { state: 'failed', detail: `The page answered ${response.status}.` });
        return;
      }
      const { text } = await readCapped(response, LINK_BYTES_MAX);
      const html = /html/i.test(response.headers.get('content-type') ?? '') || /^\s*</.test(text);
      title = (html && /<title[^>]*>([^<]{1,200})<\/title>/i.exec(text)?.[1]?.trim()) || title;
      got = words(html ? htmlToText(text) : text);
    } catch (error) {
      this.setState(row.id, { state: 'failed', detail: plainFetchError(error) });
      return;
    }
    if (!got.ok) {
      this.setState(row.id, { state: 'failed', detail: got.why });
      return;
    }
    const at = this.deps.now();
    this.deps.data.removeOwnKnowledge(`kf:${row.id}:`);
    const items = itemsOf(`kf:${row.id}:page`, decodeEntities(title), got.text, { from: 'link', url: row.target }, at);
    this.deps.data.putOwnKnowledge(items);
    this.setState(row.id, { state: 'kept', detail: '', files: 1, items: items.length, readAt: at });
  }

  /** Fetches a page, following up to 5 redirects; each hop is checked as a pasted link and fetched public-only. */
  private async fetchFollowing(start: string): Promise<Response> {
    let url = start;
    const signal = AbortSignal.timeout(20_000);
    for (let hop = 0; ; hop++) {
      const response = await this.deps.fetch(url, {
        signal,
        redirect: 'manual',
        headers: { Accept: 'text/html, text/plain;q=0.9, */*;q=0.5' },
      });
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || !location || hop >= 5) return response;
      void response.body?.cancel().catch(() => undefined);
      url = checkedLink(new URL(location, url).href);
    }
  }

  private async readOneFile(row: SourceRow): Promise<void> {
    const info = await stat(row.target).catch(() => null);
    if (!info?.isFile()) {
      this.deps.data.removeOwnKnowledge(`kf:${row.id}:`);
      this.setState(row.id, { state: 'missing', detail: 'The file is no longer there.', files: 0, items: 0 });
      return;
    }
    const done = await this.readFile(row.id, row.target, info);
    this.setState(row.id, {
      state: done.ok ? 'kept' : 'failed',
      detail: done.ok ? '' : done.why,
      files: done.ok ? 1 : 0,
      items: this.countItems(row.id),
      readAt: this.deps.now(),
    });
  }

  private async readFolder(row: SourceRow): Promise<void> {
    const info = await stat(row.target).catch(() => null);
    if (!info?.isDirectory()) {
      this.unwatch(row.id);
      this.deps.data.removeOwnKnowledge(`kf:${row.id}:`);
      this.deps.db.prepare('DELETE FROM knowledge_files WHERE source_id = ?').run(row.id);
      this.setState(row.id, { state: 'missing', detail: 'The folder is not there.', files: 0, items: 0 });
      return;
    }
    if (!this.row(row.id)) return;
    this.watchFolder(row);
    const { files, cut } = await walk(row.target);
    const known = new Map(
      (
        this.deps.db
          .prepare('SELECT path, mtime, size, error FROM knowledge_files WHERE source_id = ?')
          .all(row.id) as unknown as { path: string; mtime: number; size: number; error: string | null }[]
      ).map(file => [file.path, file]),
    );
    const seen = new Set<string>();
    for (const path of files) {
      if (!this.row(row.id)) return;
      seen.add(path);
      const fileInfo = await stat(path).catch(() => null);
      if (!fileInfo?.isFile()) continue;
      const before = known.get(path);
      if (before && before.mtime === Math.floor(fileInfo.mtimeMs) && before.size === fileInfo.size) continue;
      await this.readFile(row.id, path, fileInfo);
    }
    // Files taken out of the folder leave his knowledge
    for (const path of known.keys()) {
      if (seen.has(path)) continue;
      this.deps.data.removeOwnKnowledge(`kf:${row.id}:${fileKey(path)}:`);
      this.deps.db.prepare('DELETE FROM knowledge_files WHERE source_id = ? AND path = ?').run(row.id, path);
    }
    const failed = Number(
      (
        this.deps.db
          .prepare('SELECT COUNT(*) AS n FROM knowledge_files WHERE source_id = ? AND error IS NOT NULL')
          .get(row.id) as { n: number }
      ).n,
    );
    const kept = seen.size - failed;
    const notes = [
      failed ? `${failed} ${failed === 1 ? 'file' : 'files'} could not be read.` : '',
      cut ? `Only the first ${FOLDER_FILES_MAX} files are read.` : '',
    ].filter(Boolean);
    this.setState(row.id, {
      state: 'kept',
      detail: notes.join(' '),
      files: Math.max(kept, 0),
      items: this.countItems(row.id),
      readAt: this.deps.now(),
    });
  }

  /** One file's words as items under its source, replacing what it gave before. */
  private async readFile(
    sourceId: string,
    path: string,
    info: { size: number; mtimeMs: number },
  ): Promise<{ ok: true } | { ok: false; why: string }> {
    const prefix = `kf:${sourceId}:${fileKey(path)}:`;
    const got: FileWords =
      info.size > FILE_BYTES_MAX
        ? { ok: false, why: 'The file is too large to read.' }
        : await readFileWords(path, this.deps.run);
    this.deps.data.removeOwnKnowledge(prefix);
    if (got.ok) {
      const date = new Date(info.mtimeMs).toISOString().slice(0, 10);
      this.deps.data.putOwnKnowledge(
        itemsOf(prefix.slice(0, -1), basename(path), got.text, { from: 'file', path, date }, Math.floor(info.mtimeMs)),
      );
    }
    this.deps.db
      .prepare(
        `INSERT INTO knowledge_files (source_id, path, mtime, size, error) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (source_id, path) DO UPDATE SET mtime = excluded.mtime, size = excluded.size, error = excluded.error`,
      )
      .run(sourceId, path, Math.floor(info.mtimeMs), info.size, got.ok ? null : got.why);
    return got.ok ? { ok: true } : got;
  }

  private watchFolder(row: SourceRow): void {
    if (this.deps.watch === false || this.watchers.has(row.id)) return;
    try {
      const watcher = watch(row.target, { recursive: true, persistent: false }, () => {
        // A burst of changes (a copy of many files) is read once, a moment after it ends
        clearTimeout(this.timers.get(row.id));
        this.timers.set(
          row.id,
          setTimeout(() => {
            this.timers.delete(row.id);
            void this.read(row.id);
          }, 3000),
        );
      });
      watcher.on('error', () => this.unwatch(row.id));
      this.watchers.set(row.id, watcher);
    } catch {
      // Not watched: the rescan still finds the changes
    }
  }

  private unwatch(id: string): void {
    this.watchers.get(id)?.close();
    this.watchers.delete(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  private async checkedPlace(kind: 'file' | 'folder', input: string, allowProtected = false): Promise<string> {
    const typed = input.trim();
    if (!typed || typed.includes('\0')) fail('invalid', 'Choose a file or folder on this Mac.');
    const expanded = typed === '~' ? this.home : typed.startsWith('~/') ? join(this.home, typed.slice(2)) : typed;
    if (!isAbsolute(expanded)) fail('invalid', 'Choose a file or folder on this Mac.');
    let real: string;
    try {
      real = await realpath(resolve(expanded));
    } catch {
      fail('not_found', 'That is not on this Mac any more.');
    }
    const info = await stat(real).catch(() => null);
    if (kind === 'folder' && !info?.isDirectory()) fail('invalid', 'That is a file, not a folder.');
    if (kind === 'file' && !info?.isFile()) fail('invalid', 'That is a folder: add it as a folder.');
    if (kind === 'file' && !isReadable(real)) fail('invalid', 'Ava cannot read this kind of file yet.');
    const realHome = await realpath(resolve(this.home)).catch(() => resolve(this.home));
    const refused = refusedPlace(real, realHome, kind, this.deps.systemRoots ?? SYSTEM_ROOTS);
    if (refused) fail('invalid', refused);
    // Ava's own code and Ava Brain's folder are read only on his "Add anyway" for this place (security/paths.ts)
    const why = this.deps.dataDir ? protectedWhy(real, { home: realHome, dataDir: this.deps.dataDir }) : null;
    if (why && !allowProtected) {
      this.deps.warn?.(`A knowledge source was refused: ${why}`);
      this.deps.blocked?.('knowledge', real, why);
      fail('forbidden', `This is ${why}, so Ava does not read it. ${PROTECTED_PLACE_NOTE}`);
    }
    return real;
  }

  private rows(): SourceRow[] {
    return this.deps.db
      .prepare('SELECT * FROM knowledge_sources ORDER BY builtin DESC, added_at DESC')
      .all() as unknown as SourceRow[];
  }

  private row(id: string): SourceRow | undefined {
    return this.deps.db.prepare('SELECT * FROM knowledge_sources WHERE id = ?').get(id) as SourceRow | undefined;
  }

  private countItems(id: string): number {
    return this.deps.data.countOwnKnowledge(`kf:${id}:`);
  }

  private setState(
    id: string,
    change: { state: State; detail?: string; files?: number; items?: number; readAt?: number },
  ): void {
    const row = this.row(id);
    if (!row) return;
    this.deps.db
      .prepare('UPDATE knowledge_sources SET state = ?, detail = ?, files = ?, items = ?, read_at = ? WHERE id = ?')
      .run(
        change.state,
        change.detail ?? (change.state === 'reading' ? row.detail : ''),
        change.files ?? row.files,
        change.items ?? row.items,
        change.readAt ?? row.read_at,
        id,
      );
  }
}

const view = (row: SourceRow): KnowledgeSourceView => ({
  id: row.id,
  kind: row.kind,
  target: row.target,
  builtin: row.builtin === 1,
  state: row.state,
  detail: row.detail,
  files: row.files,
  items: row.items,
  addedAt: row.added_at,
  readAt: row.read_at,
});

export const fileKey = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 16);

/** A text as knowledge items, one per part: "<name>", or "<name> (part 2 of 3)". */
export function itemsOf(
  idBase: string,
  name: string,
  text: string,
  facts: Record<string, string>,
  at: number,
): BrainDataItem[] {
  const parts = splitText(text);
  return parts.map((part, index) => ({
    id: `${idBase}:${index}`,
    title: (parts.length > 1 ? `${name} (part ${index + 1} of ${parts.length})` : name).slice(0, 300),
    text: part,
    facts: Object.fromEntries(Object.entries(facts).map(([key, value]) => [key, value.slice(0, 300)])),
    aliases: [name.slice(0, 200)],
    updatedAt: at,
  }));
}

/** Why a resolved place may not be read: the disk or the home folder whole, ~/Library, the system, anything hidden. */
export function refusedPlace(
  real: string,
  realHome: string,
  kind: 'file' | 'folder',
  systemRoots: string[],
): string | null {
  if (kind === 'folder' && (real === sep || isInside(real, realHome))) {
    return 'Choose a folder of documents, not your whole disk or home folder.';
  }
  if (isInside(join(realHome, 'Library'), real)) return 'Ava does not read the ~/Library folder.';
  if (systemRoots.some(root => isInside(root, real))) return 'Ava does not read system folders.';
  if (real.split(sep).some(part => part.startsWith('.'))) return 'Ava does not read hidden files or folders.';
  return null;
}

function checkedLink(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    fail('invalid', 'Paste the whole web address, starting with https://.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail('invalid', 'Only web pages can be added as links.');
  if (url.username || url.password) fail('invalid', 'A link with a sign-in in it cannot be added.');
  url.hash = '';
  return url.href;
}

/** Whether a folder is the top of a checkout of Ava's own repository (its `.git` names her remote). */
function isOwnCheckout(dir: string): boolean {
  return existsSync(join(dir, '.git')) && inOwnRepository(dir);
}

/** The readable files under a folder, not following links, skipping hidden and package folders. */
async function walk(root: string): Promise<{ files: string[]; cut: boolean }> {
  const files: string[] = [];
  let cut = false;
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (depth > FOLDER_DEPTH_MAX || cut) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      // A checkout of Ava's own code inside his folder is not read unless he added that folder itself
      if (entry.isDirectory() && path !== root && isOwnCheckout(path)) continue;
      if (entry.isDirectory()) await visit(path, depth + 1);
      else if (entry.isFile() && isReadable(path)) {
        if (files.length >= FOLDER_FILES_MAX) {
          cut = true;
          return;
        }
        // A file that turned into a link since readdir is not followed
        const info = await lstat(path).catch(() => null);
        if (info?.isFile()) files.push(path);
      }
    }
  };
  await visit(root, 0);
  return { files, cut };
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function plainFetchError(error: unknown): string {
  const message = (error as Error).message ?? '';
  if (/timeout|aborted/i.test(message)) return 'The page took too long to answer.';
  if (/private|local|refused to/i.test(message)) return 'Ava reads public web pages only.';
  return 'The page could not be reached.';
}
