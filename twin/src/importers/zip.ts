import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

/**
 * A small zip reader: lists a zip's entries and reads one into memory, in place. An Instagram archive is gigabytes
 * of media around a few megabytes of message JSON; nothing is ever unpacked to disk, so an entry's name cannot write
 * anywhere. Stored and deflated entries, with Zip64 sizes and offsets.
 */

export interface ZipEntry {
  name: string;
  method: number;
  packed: number;
  size: number;
  offset: number;
}

export const ZIP_ENTRIES_MAX = 400_000;
export const ZIP_ENTRY_BYTES_MAX = 256 * 1024 * 1024;

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await file.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) break;
    done += bytesRead;
  }
  return done === length ? buffer : buffer.subarray(0, done);
}

export class ZipFile {
  private constructor(
    private readonly file: FileHandle,
    readonly entries: ZipEntry[],
  ) {}

  static async open(path: string): Promise<ZipFile> {
    const file = await open(path, 'r');
    try {
      return new ZipFile(file, await listEntries(file));
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async read(entry: ZipEntry): Promise<Buffer> {
    if (entry.size > ZIP_ENTRY_BYTES_MAX || entry.packed > ZIP_ENTRY_BYTES_MAX) {
      throw new Error('A file inside the zip is too large to read.');
    }
    const header = await readAt(this.file, entry.offset, 30);
    if (header.length < 30 || header.readUInt32LE(0) !== LOCAL) throw new Error('The zip is damaged.');
    const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    const packed = await readAt(this.file, start, entry.packed);
    if (packed.length !== entry.packed) throw new Error('The zip is cut short.');
    if (entry.method === 0) return packed;
    if (entry.method !== 8) throw new Error('The zip uses a compression this reader does not know.');
    return inflateRawSync(packed, { maxOutputLength: ZIP_ENTRY_BYTES_MAX });
  }

  async close(): Promise<void> {
    await this.file.close();
  }
}

async function listEntries(file: FileHandle): Promise<ZipEntry[]> {
  const { size } = await file.stat();
  const tailLength = Math.min(size, 65_557);
  const tail = await readAt(file, size - tailLength, tailLength);
  let at = -1;
  for (let index = tail.length - 22; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) === EOCD) {
      at = index;
      break;
    }
  }
  if (at < 0) throw new Error('This is not a zip file.');
  let count = tail.readUInt16LE(at + 10);
  let directorySize = tail.readUInt32LE(at + 12);
  let directoryOffset = tail.readUInt32LE(at + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    const locatorAt = at - 20;
    if (locatorAt < 0 || tail.readUInt32LE(locatorAt) !== EOCD64_LOCATOR) throw new Error('The zip is damaged.');
    const recordOffset = Number(tail.readBigUInt64LE(locatorAt + 8));
    const record = await readAt(file, recordOffset, 56);
    if (record.length < 56 || record.readUInt32LE(0) !== EOCD64) throw new Error('The zip is damaged.');
    count = Number(record.readBigUInt64LE(32));
    directorySize = Number(record.readBigUInt64LE(40));
    directoryOffset = Number(record.readBigUInt64LE(48));
  }
  if (count > ZIP_ENTRIES_MAX) throw new Error('The zip holds too many files.');
  // The directory lies inside the file: a size that says otherwise would have this reader ask for memory it made up
  if (directoryOffset < 0 || directorySize < 0 || directoryOffset + directorySize > size) {
    throw new Error('The zip is damaged.');
  }
  const directory = await readAt(file, directoryOffset, directorySize);
  const entries: ZipEntry[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== CENTRAL) {
      throw new Error('The zip is damaged.');
    }
    const flags = directory.readUInt16LE(cursor + 8);
    const method = directory.readUInt16LE(cursor + 10);
    let packed = directory.readUInt32LE(cursor + 20);
    let unpacked = directory.readUInt32LE(cursor + 24);
    const nameLength = directory.readUInt16LE(cursor + 28);
    const extraLength = directory.readUInt16LE(cursor + 30);
    const commentLength = directory.readUInt16LE(cursor + 32);
    let offset = directory.readUInt32LE(cursor + 42);
    const nameBytes = directory.subarray(cursor + 46, cursor + 46 + nameLength);
    // Bit 11: the name is UTF-8; older zips use a code page whose ASCII part reads the same
    const name = nameBytes.toString(flags & 0x800 ? 'utf8' : 'latin1');
    const extraEnd = cursor + 46 + nameLength + extraLength;
    let extraAt = cursor + 46 + nameLength;
    while (extraAt + 4 <= extraEnd) {
      const id = directory.readUInt16LE(extraAt);
      const length = directory.readUInt16LE(extraAt + 2);
      if (id === 0x0001) {
        // Zip64: the fields that overflowed, in this order
        let field = extraAt + 4;
        if (unpacked === 0xffffffff) {
          unpacked = Number(directory.readBigUInt64LE(field));
          field += 8;
        }
        if (packed === 0xffffffff) {
          packed = Number(directory.readBigUInt64LE(field));
          field += 8;
        }
        if (offset === 0xffffffff) offset = Number(directory.readBigUInt64LE(field));
      }
      extraAt += 4 + length;
    }
    if (!name.endsWith('/')) entries.push({ name, method, packed, size: unpacked, offset });
    cursor = extraEnd + commentLength;
  }
  return entries;
}
