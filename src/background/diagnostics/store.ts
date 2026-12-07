// The diagnostics ring's record (#177), in storage.local. No side effects on import and safe where there is no
// Chrome (unit tests): the registry and the connector catalogue note things from code that runs everywhere.
import { addEntry, dropEntry } from './ring';
import type { DiagnosticKind, DiagnosticRing } from './ring';

const KEY = 'diagnosticsRing';
// The connector list is built for every step: one write a minute for the same thing is plenty
const SAME_EVERY_MS = 60_000;

const area = (): chrome.storage.StorageArea | null =>
  typeof chrome !== 'undefined' && chrome.storage?.local ? chrome.storage.local : null;

export async function loadRing(): Promise<DiagnosticRing> {
  const local = area();
  if (!local) return [];
  const stored = (await local.get(KEY))[KEY];
  return Array.isArray(stored) ? (stored as DiagnosticRing) : [];
}

let writing: Promise<unknown> = Promise.resolve();
function update(change: (ring: DiagnosticRing) => DiagnosticRing): Promise<DiagnosticRing> {
  const next = writing.then(async () => {
    const local = area();
    if (!local) return [];
    const ring = change(await loadRing());
    await local.set({ [KEY]: ring });
    return ring;
  });
  writing = next.catch(() => undefined);
  return next;
}

const lastNoted = new Map<string, number>();

/** Notes one sighting. Never throws and never waits: a diagnostic must not break what it watches. */
export function noteDiagnostic(kind: DiagnosticKind, name: string, detail: string | null = null): void {
  const now = Date.now();
  const key = `${kind}|${name}`;
  if (now - (lastNoted.get(key) ?? 0) < SAME_EVERY_MS) return;
  lastNoted.set(key, now);
  void update(ring => addEntry(ring, kind, name, detail, now)).catch(() => undefined);
}

export function forgetDiagnostic(kind: DiagnosticKind, name: string): Promise<DiagnosticRing> {
  lastNoted.delete(`${kind}|${name}`);
  return update(ring => dropEntry(ring, kind, name));
}

export function clearRing(): Promise<DiagnosticRing> {
  lastNoted.clear();
  return update(() => []);
}
