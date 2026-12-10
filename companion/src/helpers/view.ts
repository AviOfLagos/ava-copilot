import type { HelperView } from '@protocol';
import { toolInfo } from '../permissions/store';
import type { Helper } from './store';

/**
 * A helper as the window shows it (docs/agent-ui/spec.md §3.4). The can / can't line is made here from the tools it
 * was given, in fixed words: a model never writes what a helper may do.
 */

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** "can read a web page, keep a note · asks you before it sends or acts" */
export function canLine(envelope: readonly string[]): { can: string; cant: string } {
  const infos = envelope.map(toolInfo);
  const can = infos.length ? `can ${infos.map(info => lower(info.label)).join(', ')}` : 'can do nothing';
  const acts = infos.some(info => info.kind === 'send' || info.kind === 'act');
  return {
    can,
    cant: acts ? 'asks you before it sends or does anything outside Ava' : 'can’t send, book or pay',
  };
}

// A helper stays in the lists this long after it ended
export const SHOWN_MS = 24 * 60 * 60_000;

export function helperView(helper: Helper, askedAt: number | null): HelperView {
  return {
    id: helper.id,
    title: helper.title,
    status: helper.status,
    ...canLine(helper.envelope),
    startedAt: helper.startedAt,
    endedAt: helper.endedAt,
    needsYou: askedAt !== null,
    askedAt,
  };
}

/** A chat's helpers worth showing: at work, or ended within the last day. Oldest first. */
export function shownHelpers(helpers: Helper[], waiting: ReadonlyMap<string, number>, now: number): HelperView[] {
  return helpers
    .filter(helper => helper.endedAt === null || now - helper.endedAt < SHOWN_MS)
    .map(helper => helperView(helper, waiting.get(helper.id) ?? null));
}
