import type { ChatListItem, HelperView } from '@protocol';

/**
 * A helper in the window's words (docs/agent-ui/spec.md §3.4). Its title is a model's: always in quotes, after fixed
 * words, so it can never read as Ava, as him, or as anyone else.
 */

export type HelperTone = 'working' | 'hold' | 'done';

export const helperActive = (helper: Pick<HelperView, 'status'>) =>
  helper.status === 'working' || helper.status === 'queued';

export function helperState(helper: HelperView): { words: string; tone: HelperTone } {
  if (helper.needsYou) return { words: 'Needs your OK', tone: 'hold' };
  switch (helper.status) {
    case 'working':
      return { words: 'Working', tone: 'working' };
    case 'queued':
      return { words: 'Waiting its turn', tone: 'working' };
    case 'done':
      return { words: 'Done', tone: 'done' };
    case 'failed':
      return { words: 'Could not finish', tone: 'done' };
    case 'stopped':
      return { words: 'Stopped', tone: 'done' };
    case 'expired':
      return { words: 'Stopped: waited 24 h for your OK', tone: 'done' };
    case 'interrupted':
      return { words: 'Interrupted when Ava restarted', tone: 'done' };
  }
}

export const helperName = (helper: Pick<HelperView, 'title'>) => `Helper “${helper.title}”`;

/** "2 helpers · 1 working · 1 needs you" */
export function helpersLine(helpers: HelperView[]): string {
  const count = `${helpers.length} helper${helpers.length === 1 ? '' : 's'}`;
  const working = helpers.filter(helper => helperActive(helper) && !helper.needsYou).length;
  const needs = helpers.filter(helper => helper.needsYou).length;
  return [count, working ? `${working} working` : '', needs ? `${needs} need${needs === 1 ? 's' : ''} you` : '']
    .filter(Boolean)
    .join(' · ');
}

// One reminder, an hour after a helper's request opened and still waits
export const REMIND_MS = 60 * 60_000;

export interface HelperNotice {
  kind: 'asks' | 'reminder' | 'ended';
  chatId: string;
  helper: HelperView;
}

export interface NoticeMemory {
  // helper id -> the askedAt it was announced for, and reminded for
  asked: Map<string, number>;
  reminded: Map<string, number>;
  // helper ids last seen at work, and those whose end was said
  active: Set<string>;
  first: boolean;
}

export const noticeMemory = (reminded: [string, number][] = []): NoticeMemory => ({
  asked: new Map(),
  reminded: new Map(reminded),
  active: new Set(),
  first: true,
});

/**
 * What to tell him about the helpers of every chat, from the chat list as just read: a request that opened, the one
 * reminder an hour later, a helper that ended. Nothing on the first read (what already waits is not news), and nothing
 * about a request or an end in the chat he is looking at, except the reminder.
 */
export function helperNotices(
  chats: Pick<ChatListItem, 'id' | 'helpers'>[],
  memory: NoticeMemory,
  now: number,
  // The chat on screen with the window in front, or null
  watching: string | null,
): HelperNotice[] {
  const notices: HelperNotice[] = [];
  const active = new Set<string>();
  for (const chat of chats) {
    for (const helper of chat.helpers ?? []) {
      const seen = chat.id === watching;
      if (helperActive(helper)) active.add(helper.id);
      else if (memory.active.has(helper.id) && !memory.first && !seen)
        notices.push({ kind: 'ended', chatId: chat.id, helper });
      if (helper.askedAt === null) continue;
      if (memory.asked.get(helper.id) !== helper.askedAt) {
        memory.asked.set(helper.id, helper.askedAt);
        if (!memory.first && !seen) notices.push({ kind: 'asks', chatId: chat.id, helper });
      } else if (now - helper.askedAt >= REMIND_MS && memory.reminded.get(helper.id) !== helper.askedAt) {
        memory.reminded.set(helper.id, helper.askedAt);
        notices.push({ kind: 'reminder', chatId: chat.id, helper });
      }
    }
  }
  memory.active = active;
  memory.first = false;
  return notices;
}

/** A notification's words: fixed, with nothing a model wrote (it shows on a locked screen). */
export function noticeWords(kind: HelperNotice['kind']): { title: string; body: string } {
  if (kind === 'ended') return { title: 'A helper finished', body: 'Open the chat to read what it found.' };
  if (kind === 'reminder')
    return {
      title: 'A helper still needs your OK',
      body: 'It has waited an hour. It stops by itself after a day, and nothing is done.',
    };
  return { title: 'A helper needs your OK', body: 'It asks before it does something. Open the chat to answer.' };
}
