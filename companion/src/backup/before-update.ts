import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { AVA_DB_FILE } from '../assistant/store';
import type { Logger } from '../log';

/**
 * A copy of ava.db taken when a new Ava Brain build starts for the first time, before its stores add their tables and
 * columns: whatever a new build does to his data, the copy from just before it is in `<data>/before-update/`.
 * The last three are kept. A failed copy never stops Ava Brain; it is tried again at the next start.
 */

export const BEFORE_UPDATE_DIR = 'before-update';
const STAMP_FILE = 'last-build.json';
const KEEP = 3;

/** This build's identity: the hash of the running Ava Brain file (dist/nex-brain.mjs when packaged). */
export function currentBuild(file = fileURLToPath(import.meta.url)): string {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16);
  } catch {
    return 'unknown';
  }
}

export type BeforeUpdate = 'first' | 'same' | 'saved' | 'failed';

export function snapshotBeforeUpdate(deps: {
  dataDir: string;
  build: string;
  log: Logger;
  now?: () => number;
}): BeforeUpdate {
  const now = deps.now ?? Date.now;
  const stampPath = join(deps.dataDir, STAMP_FILE);
  const writeStamp = () =>
    writeFileSync(stampPath, `${JSON.stringify({ build: deps.build, at: now() })}\n`, { mode: 0o600 });
  let last: string | null = null;
  try {
    last = (JSON.parse(readFileSync(stampPath, 'utf8')) as { build?: unknown }).build as string;
  } catch {
    last = null;
  }
  if (last === deps.build) return 'same';
  const db = join(deps.dataDir, AVA_DB_FILE);
  if (!existsSync(db)) {
    writeStamp();
    return 'first';
  }
  try {
    const dir = join(deps.dataDir, BEFORE_UPDATE_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const target = join(dir, `${now()}-${(last ?? 'unknown').slice(0, 8)}-to-${deps.build.slice(0, 8)}.db`);
    // VACUUM INTO makes a consistent copy even with the WAL beside it or another reader open
    const source = new DatabaseSync(db);
    try {
      source.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
    } finally {
      source.close();
    }
    chmodSync(target, 0o600);
    const copies = readdirSync(dir)
      .filter(name => /^\d+-.+\.db$/.test(name))
      .sort((a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10));
    for (const old of copies.slice(KEEP)) rmSync(join(dir, old), { force: true });
    writeStamp();
    deps.log.info('ava.db copied before a new build', { from: last, to: deps.build });
    return 'saved';
  } catch (error) {
    deps.log.warn('ava.db could not be copied before a new build', { error: (error as Error).message });
    return 'failed';
  }
}
