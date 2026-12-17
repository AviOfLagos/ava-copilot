import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * His choices on disk (Application Support/Ava, outside Ava.app, so an update never touches them). Three rules keep
 * them through every update:
 *   - a new build's defaults only fill what he never set: a saved value always wins, and keys this build does not
 *     know are kept for the build that does (mergeDefaults, updateDurable)
 *   - a file that is not JSON is set aside, never written over (readDurable); one that cannot be read at all is left
 *     alone and a change to it fails (updateDurable)
 */

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `saved` with `defaults` filling only what it lacks, nested objects alike; nothing saved is dropped or replaced. */
export function mergeDefaults<T extends Plain>(saved: unknown, defaults: T): T {
  if (!isPlain(saved)) return structuredClone(defaults);
  const merged: Plain = { ...saved };
  for (const [key, value] of Object.entries(defaults)) {
    const kept = saved[key];
    if (kept === undefined) merged[key] = structuredClone(value);
    else if (isPlain(value) && isPlain(kept)) merged[key] = mergeDefaults(kept, value);
  }
  return merged as T;
}

export type DurableRead = { value: unknown; state: 'read' | 'missing' | 'set-aside' | 'unavailable' };

/**
 * The parsed file, or `missing`. A file that is there but not JSON is renamed to `<file>.unreadable-<time>` so the
 * next write cannot replace what he had; the caller then uses its defaults.
 */
export async function readDurable(file: string, now: () => number = Date.now): Promise<DurableRead> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    // Only a file that is not there is missing; one that cannot be read now (permissions, a disk error) is still his
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { value: undefined, state: 'missing' };
    return { value: undefined, state: 'unavailable' };
  }
  try {
    return { value: JSON.parse(text) as unknown, state: 'read' };
  } catch {
    await rename(file, `${file}.unreadable-${now()}`).catch(() => undefined);
    return { value: undefined, state: 'set-aside' };
  }
}

/** Written whole or not at all (a temporary file renamed over it), readable by him only. */
export async function writeDurable(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // Its own temporary name, so two quick writes never rename each other's file away
  const temporary = `${file}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

/** Reads the record, merges this build's defaults, applies his change and writes it back with every other key kept. */
export async function updateDurable<T extends Plain>(file: string, defaults: T, change: Partial<T>): Promise<T> {
  const read = await readDurable(file);
  // Writing now would replace a file that is there but could not be read with defaults and this one change
  if (read.state === 'unavailable') throw new Error(`${file} could not be read, so it was not changed`);
  const next = { ...mergeDefaults(read.value, defaults), ...change } as T;
  await writeDurable(file, next);
  return next;
}

/** The record with this build's defaults filling what it lacks; never written here. */
export async function loadDurable<T extends Plain>(file: string, defaults: T): Promise<T> {
  return mergeDefaults((await readDurable(file)).value, defaults);
}
