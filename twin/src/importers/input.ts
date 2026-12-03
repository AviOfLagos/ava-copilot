import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import type { SeenContact, SeenConversation, SeenMessage, Settings } from '../types';
import { TwinError } from '../types';
import { ZipFile } from './zip';

/**
 * What an importer reads from, and what it gives back. An export is a file, a folder or a zip; the importer sees the
 * same thing in each case: names it can list and read.
 */

export const FILE_BYTES_MAX = 256 * 1024 * 1024;
const FOLDER_ENTRIES_MAX = 400_000;
const FOLDER_DEPTH_MAX = 12;

export interface ImportInput {
  // The export's own name (the file, folder or zip), without its path
  readonly name: string;
  readonly path: string;
  readonly kind: 'file' | 'folder' | 'zip';
  // Every file inside, as forward-slash paths; a lone file lists itself
  readonly files: string[];
  read(file: string): Promise<Buffer>;
  // Size and newest change of the whole thing, to tell one export from another
  readonly stamp: string;
  close(): Promise<void>;
}

export async function openInput(path: string): Promise<ImportInput> {
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new TwinError('unreadable', 'That file or folder could not be opened.');
  }
  const name = basename(path);
  if (info.isDirectory()) {
    const files: string[] = [];
    let newest = info.mtimeMs;
    let bytes = 0;
    const walk = async (folder: string, depth: number): Promise<void> => {
      if (depth > FOLDER_DEPTH_MAX) return;
      // By name: the order a disk lists files in must not change what an import makes
      const entries = (await readdir(folder, { withFileTypes: true })).sort((x, y) => (x.name < y.name ? -1 : 1));
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = join(folder, entry.name);
        if (entry.isDirectory()) await walk(full, depth + 1);
        else if (entry.isFile()) {
          if (files.length >= FOLDER_ENTRIES_MAX)
            throw new TwinError('unreadable', 'That folder holds too many files.');
          files.push(relative(path, full).split(sep).join('/'));
          // Only the text an importer could want is sized: media is never opened
          if (/\.(json|txt|vcf|html)$/i.test(entry.name)) {
            const each = await lstat(full);
            newest = Math.max(newest, each.mtimeMs);
            bytes += each.size;
          }
        }
      }
    };
    await walk(path, 0);
    const known = new Set(files);
    return {
      name,
      path,
      kind: 'folder',
      files,
      stamp: `${files.length}:${bytes}:${Math.round(newest)}`,
      async read(file) {
        if (!known.has(file)) throw new TwinError('unreadable', 'That file is not in the folder.');
        const full = join(path, ...file.split('/'));
        if ((await stat(full)).size > FILE_BYTES_MAX) throw new TwinError('unreadable', 'A file is too large to read.');
        return readFile(full);
      },
      async close() {},
    };
  }
  if (!info.isFile()) throw new TwinError('unreadable', 'That is not a file or a folder.');
  const stamp = `${info.size}:${Math.round(info.mtimeMs)}`;
  if (/\.zip$/i.test(name)) {
    let zip: ZipFile;
    try {
      zip = await ZipFile.open(path);
    } catch (error) {
      throw new TwinError('unreadable', (error as Error).message);
    }
    const byName = new Map(zip.entries.map(entry => [entry.name, entry]));
    return {
      name,
      path,
      kind: 'zip',
      files: [...byName.keys()],
      stamp,
      async read(file) {
        const entry = byName.get(file);
        if (!entry) throw new TwinError('unreadable', 'That file is not in the zip.');
        try {
          return await zip.read(entry);
        } catch (error) {
          throw new TwinError('unreadable', (error as Error).message);
        }
      },
      close: () => zip.close(),
    };
  }
  if (info.size > FILE_BYTES_MAX) throw new TwinError('unreadable', 'That file is too large to read.');
  return {
    name,
    path,
    kind: 'file',
    files: [name],
    stamp,
    read: async () => readFile(path),
    async close() {},
  };
}

/** Where an importer puts what it reads. */
export interface Emit {
  contact(contact: SeenContact): void;
  conversation(conversation: SeenConversation): void;
  message(message: SeenMessage): void;
  // The user's own name as this export shows it, once the importer worked it out
  me(name: string): void;
}

export interface Importer {
  kind: string;
  // What the user reads in the list of sources
  label: string;
  // 0..1: how sure it is that this input is its kind of export (cheap: names only, at most one small read)
  detect(input: ImportInput): Promise<number>;
  read(input: ImportInput, emit: Emit, settings: Settings): Promise<void>;
}

/** Text of an export file: UTF-8, or UTF-16 when it starts with that byte-order mark. */
export function decodeText(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString('utf8');
  }
  return bytes.toString('utf8');
}
