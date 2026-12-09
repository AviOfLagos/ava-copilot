import { DEFAULT_APPEARANCE_SETTINGS, normalizeAppearance } from '@appearance';
import type { AppearanceSettingsConfig } from '@appearance';
import { DESKTOP_SETTINGS_ROUTES, desktopSettingsListReplySchema, desktopSettingsSetReplySchema } from '@protocol';
import { applyAppearance, cachedAppearance } from '../../appearance';
import { callView } from '../ui';

/**
 * One look for the window and the extension (docs/appearance.md, docs/desktop-port.md §1). The window keeps its own
 * copy (the main process's appearance.json) so it paints at once; the shared record in Ava Brain is the one both
 * change. As in the extension's sync, the copy last made shared is kept: a window copy that differs from it was
 * changed here (the header's Look menu) and is sent; otherwise a different shared record was changed in your browser and
 * is taken.
 */

const MARK_KEY = 'ava-look-shared';
export const LOOK_SYNC_MS = 15_000;

export type LookStep = 'none' | 'send' | 'take';

export function lookStep(local: AppearanceSettingsConfig, shared: unknown, mark: string | null): LookStep {
  if (shared === null || shared === undefined) return 'none';
  const here = JSON.stringify(normalizeAppearance(local));
  const there = JSON.stringify(normalizeAppearance(shared));
  if (here === there) return 'none';
  // Never shared from here before: Chrome's look wins, as the extension's own first copy does
  if (mark === null || mark === here) return 'take';
  return 'send';
}

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;

const mark = (settings: AppearanceSettingsConfig) =>
  localStorage.setItem(MARK_KEY, JSON.stringify(normalizeAppearance(settings)));

// Everything that shows the look (the header's Look menu, Settings › Look) hears each new one at once
const listeners = new Set<(look: AppearanceSettingsConfig) => void>();

/** Calls `listener` with each look this window takes or makes; returns the way to stop. */
export function onLook(listener: (look: AppearanceSettingsConfig) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows `settings` in this window and keeps it as the window's own copy. */
async function showLook(settings: AppearanceSettingsConfig): Promise<AppearanceSettingsConfig> {
  const record = await window.ava.setAppearance(settings);
  applyAppearance(record, systemDark());
  for (const listener of listeners) listener(record);
  return record;
}

/**
 * His change in Settings: shown here at once, then shared through Ava Brain. It counts as shared only once Ava Brain
 * took it, so a change made while Ava Brain is closed is sent on a later round instead of being undone.
 */
export function changeLook(changes: Partial<AppearanceSettingsConfig>): Promise<void> {
  return oneAtATime(async () => {
    const next = await showLook(normalizeAppearance({ ...cachedAppearance(), ...changes }));
    await setShared(next);
    mark(next);
  });
}

// A change and a round never overlap: a round that read the record before a change would undo it
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

/** Writes the shared record on the copy Ava Brain has now. */
async function setShared(look: AppearanceSettingsConfig): Promise<void> {
  const { records } = await callView(DESKTOP_SETTINGS_ROUTES.list, {}, desktopSettingsListReplySchema);
  const base = records.find(record => record.name === 'appearance-settings')?.updatedAt ?? 0;
  await callView(
    DESKTOP_SETTINGS_ROUTES.set,
    { name: 'appearance-settings', changes: look, base },
    desktopSettingsSetReplySchema,
  );
}

/** One round: the window's change goes to Ava Brain, or Chrome's comes here. */
export function syncLook(): Promise<LookStep> {
  return oneAtATime(lookRound);
}

async function lookRound(): Promise<LookStep> {
  const { records } = await callView(DESKTOP_SETTINGS_ROUTES.list, {}, desktopSettingsListReplySchema);
  const shared = records.find(record => record.name === 'appearance-settings')?.value ?? null;
  const local = (await window.ava.appearance()) ?? DEFAULT_APPEARANCE_SETTINGS;
  const step = lookStep(local, shared, localStorage.getItem(MARK_KEY));
  if (step === 'take') mark(await showLook(normalizeAppearance(shared)));
  if (step === 'send') {
    const changes = normalizeAppearance(local);
    await setShared(changes);
    mark(changes);
  }
  if (step === 'none' && shared) mark(local);
  return step;
}

/** Keeps the look shared while the window is open; Ava Brain closed just waits for the next round. */
export function startLookSync(): void {
  const round = () => void syncLook().catch(() => undefined);
  round();
  setInterval(round, LOOK_SYNC_MS);
}
