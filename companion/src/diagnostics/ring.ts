import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIAGNOSTIC_KINDS } from '@protocol';
import type { DiagnosticEntry, DiagnosticKind } from '@protocol';

/**
 * The diagnostics ring (#177): things in Ava Brain that used to fail without a trace, kept as kinds, names code chose
 * and counts. Never a message, an address, a tool's arguments or anything read from outside. A ring, not a log: the
 * newest RING_MAX distinct things. Kept in `diagnostics.json` (0600) beside ava.db, so Ava Keys, a separate process,
 * reads it for `get_status`. Plain code; nothing here calls a model.
 */

export const DIAGNOSTICS_FILE = 'diagnostics.json';
export const RING_MAX = 50;
const NAME_MAX = 120;
const DETAIL_MAX = 200;

const clip = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);
const isKind = (value: unknown): value is DiagnosticKind =>
  typeof value === 'string' && (DIAGNOSTIC_KINDS as readonly string[]).includes(value);

/** Adds one sighting to a ring: the same kind and name counts up; the oldest goes when it is full. Pure. */
export function addSighting(
  ring: readonly DiagnosticEntry[],
  kind: DiagnosticKind,
  name: string,
  detail: string | null,
  now: number,
): DiagnosticEntry[] {
  const cleanName = clip(name, NAME_MAX) || 'unnamed';
  const before = ring.find(entry => entry.kind === kind && entry.name === cleanName);
  const entry: DiagnosticEntry = {
    kind,
    name: cleanName,
    detail: detail === null ? null : clip(detail, DETAIL_MAX),
    count: (before?.count ?? 0) + 1,
    firstAt: before?.firstAt ?? now,
    lastAt: now,
  };
  const rest = ring.filter(item => item !== before);
  return [entry, ...rest].sort((a, b) => b.lastAt - a.lastAt).slice(0, RING_MAX);
}

/** Reads a ring file, dropping anything that is not a ring entry. Never throws: a missing file is an empty ring. */
export function readRing(dataDir: string): DiagnosticEntry[] {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, DIAGNOSTICS_FILE), 'utf8')) as { entries?: unknown };
    if (!Array.isArray(raw.entries)) return [];
    return raw.entries
      .filter(
        (item): item is DiagnosticEntry =>
          Boolean(item) &&
          isKind((item as DiagnosticEntry).kind) &&
          typeof (item as DiagnosticEntry).name === 'string' &&
          Number.isInteger((item as DiagnosticEntry).count) &&
          (item as DiagnosticEntry).count > 0 &&
          Number.isInteger((item as DiagnosticEntry).firstAt) &&
          Number.isInteger((item as DiagnosticEntry).lastAt),
      )
      .map(item => ({
        kind: item.kind,
        name: clip(item.name, NAME_MAX),
        detail: typeof item.detail === 'string' ? clip(item.detail, DETAIL_MAX) : null,
        count: item.count,
        firstAt: item.firstAt,
        lastAt: item.lastAt,
      }))
      .slice(0, RING_MAX);
  } catch {
    return [];
  }
}

export class DiagnosticsRing {
  private entries: DiagnosticEntry[];

  constructor(private readonly deps: { dataDir: string | null; now: () => number }) {
    this.entries = deps.dataDir ? readRing(deps.dataDir) : [];
  }

  /** One sighting. Never throws: a diagnostic must never break what it watches. */
  note(kind: DiagnosticKind, name: string, detail: string | null = null): void {
    try {
      this.entries = addSighting(this.entries, kind, name, detail, this.deps.now());
      this.save();
    } catch {
      // Kept in memory at least
    }
  }

  list(): DiagnosticEntry[] {
    return [...this.entries];
  }

  /** His Dismiss: the entry goes until it happens again. */
  dismiss(kind: DiagnosticKind, name: string): boolean {
    const before = this.entries.length;
    this.entries = this.entries.filter(entry => !(entry.kind === kind && entry.name === name));
    if (this.entries.length === before) return false;
    this.trySave();
    return true;
  }

  /** The thing is fixed (a connector back under the cap, or removed): its line goes. Never throws. */
  clear(kind: DiagnosticKind, name: string): void {
    const clipped = clip(name, NAME_MAX) || 'unnamed';
    const before = this.entries.length;
    this.entries = this.entries.filter(entry => !(entry.kind === kind && entry.name === clipped));
    if (this.entries.length !== before) this.trySave();
  }

  private trySave(): void {
    try {
      this.save();
    } catch {
      // Kept in memory at least
    }
  }

  private save(): void {
    if (!this.deps.dataDir) return;
    const file = join(this.deps.dataDir, DIAGNOSTICS_FILE);
    // Written whole and moved in place, so Ava Keys never reads half a file
    writeFileSync(`${file}.tmp`, JSON.stringify({ entries: this.entries }), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
}
