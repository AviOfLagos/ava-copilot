import type { ThreadMessage, ThreadRecord } from '@extension/storage';
import {
  BROWSER_FRAME_MAX,
  BROWSER_STEP_MAX,
  BROWSER_STEPS_MAX,
  BROWSER_THUMB_MAX,
} from '@src/shared/lib/protocol/companion';
import type { BrowserProgress } from '@src/shared/lib/protocol/companion';

/**
 * How a browser task Ava Brain gave is going, for the Ava app's live card (docs/desktop-tasks-browser.md, part 1):
 * the steps so far, the page, and a small picture of it when its tab is the one showing in its window. Everything here
 * is what pages said; the app shows it as text. Chrome is reached only through the deps, so this is tested without it.
 */

// A new picture of the page at most this often (Chrome allows two captures a second for the whole browser)
export const THUMB_EVERY_MS = 4000;
const THUMB_WIDTH = 480;
// The larger picture sent about once a second while he watches the card (docs/agent-ui/spec.md §3.5)
export const FRAME_WIDTH = 960;

export interface LiveDeps {
  getThread: (threadId: string) => Promise<ThreadRecord | undefined>;
  messages: (threadId: string) => Promise<ThreadMessage[]>;
  isPaused: (threadId: string) => boolean;
  currentTab: (threadId: string) => number | null;
  tab: (tabId: number) => Promise<{ title?: string; url?: string; active?: boolean; windowId?: number } | undefined>;
  // A JPEG data URL of the window's showing tab, small; null when it cannot be taken
  capture: (windowId: number, tabId: number) => Promise<string | null>;
  // The same, 960 px wide, for a watched card; left out where frames are not sent
  captureFrame?: (windowId: number, tabId: number) => Promise<string | null>;
  now: () => number;
}

/** One line per step since the task was given: what the agents said, cut short. */
export function stepsFrom(messages: readonly ThreadMessage[]): string[] {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].actor === 'user') {
      start = i + 1;
      break;
    }
  }
  return messages
    .slice(start)
    .filter(message => message.actor === 'navigator' || message.actor === 'planner')
    .map(message => oneLine(message.content))
    .filter(Boolean)
    .slice(-BROWSER_STEPS_MAX);
}

export function oneLine(text: string, max = BROWSER_STEP_MAX): string {
  // Control and invisible characters go, so a page cannot hide words in a step
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ');
  const flat = clean.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The site of a web page; null for anything that is not one. */
export function siteOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.hostname : null;
  } catch {
    return null;
  }
}

export function statusOf(thread: ThreadRecord, paused: boolean): BrowserProgress['status'] {
  if (thread.status === 'waiting_confirm') return 'waiting';
  if (paused) return 'paused';
  if (thread.retrying) return 'retrying';
  return 'running';
}

export class LiveDescriber {
  private readonly shots = new Map<string, { at: number; thumb: string | null }>();

  constructor(private readonly deps: LiveDeps) {}

  async describe(threadId: string): Promise<BrowserProgress | null> {
    const thread = await this.deps.getThread(threadId);
    if (!thread) return null;
    const steps = stepsFrom(await this.deps.messages(threadId));
    const tabId = this.deps.currentTab(threadId) ?? thread.boundTabIds[0] ?? null;
    const tab = tabId === null ? undefined : await this.deps.tab(tabId).catch(() => undefined);
    const site = siteOf(tab?.url);
    const page = site ? { title: oneLine(tab?.title || site, 200), site } : null;
    return {
      status: statusOf(thread, this.deps.isPaused(threadId)),
      activity: oneLine(thread.activity || '', 200),
      steps,
      page,
      thumb:
        // No picture while he has control: Ava is not watching what he types
        page && !this.deps.isPaused(threadId) && tab?.active && tab.windowId !== undefined && tabId !== null
          ? await this.thumb(threadId, tab.windowId, tabId)
          : null,
    };
  }

  /**
   * One larger picture of the task's page, for a card he is watching. Null while he has control (Ava is not watching
   * what he types), while the task's tab is not the one showing in its window, and for anything that is not a web page.
   */
  async frame(threadId: string): Promise<string | null> {
    if (!this.deps.captureFrame || this.deps.isPaused(threadId)) return null;
    const thread = await this.deps.getThread(threadId);
    if (!thread) return null;
    const tabId = this.deps.currentTab(threadId) ?? thread.boundTabIds[0] ?? null;
    const tab = tabId === null ? undefined : await this.deps.tab(tabId).catch(() => undefined);
    if (tabId === null || !tab?.active || tab.windowId === undefined || !siteOf(tab.url)) return null;
    const taken = await this.deps.captureFrame(tab.windowId, tabId).catch(() => null);
    // He paused while it was taken: it is dropped
    if (!taken || taken.length > BROWSER_FRAME_MAX || this.deps.isPaused(threadId)) return null;
    return taken;
  }

  private async thumb(threadId: string, windowId: number, tabId: number): Promise<string | null> {
    const last = this.shots.get(threadId);
    if (last && this.deps.now() - last.at < THUMB_EVERY_MS) return last.thumb;
    const taken = await this.deps.capture(windowId, tabId).catch(() => null);
    const thumb = taken && taken.length <= BROWSER_THUMB_MAX ? taken : null;
    this.shots.set(threadId, { at: this.deps.now(), thumb });
    // Only tasks still asked about are kept
    if (this.shots.size > 20) this.shots.delete(this.shots.keys().next().value as string);
    return thumb;
  }
}

/** The showing tab of a window as a small JPEG data URL (Chrome APIs; the service worker has OffscreenCanvas). */
export async function captureSmall(
  windowId: number,
  tabId: number,
  width = THUMB_WIDTH,
  max = BROWSER_THUMB_MAX,
): Promise<string | null> {
  // Only the tab that shows can be pictured. It is checked before and after: if he switched tabs at either end, the
  // picture may be of another page, and it is dropped
  const showing = async () => (await chrome.tabs.query({ active: true, windowId }))[0]?.id;
  if ((await showing()) !== tabId) return null;
  const full = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 60 });
  if ((await showing()) !== tabId) return null;
  const bitmap = await createImageBitmap(await (await fetch(full)).blob());
  try {
    const scale = Math.min(1, width / bitmap.width);
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // A busy page may not fit at the first quality: tried once more, smaller, then given up
    for (const quality of [0.6, 0.35]) {
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const url = `data:image/jpeg;base64,${btoa(binary)}`;
      if (url.length <= max) return url;
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/** Brings a task's tab to the front in its window, and the window to the front. */
export async function showTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
}
