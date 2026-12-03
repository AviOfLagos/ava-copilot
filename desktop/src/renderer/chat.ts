import type { ChatToolStep, ChatView, DesktopReply } from '@protocol';

/**
 * The window's conversation, as plain data: what the owner sent, Ava's answers, and short notes ("waits for your
 * click in the browser"). Pure, so it is tested without a window.
 */

export interface AttachmentMeta {
  name: string;
  kind: 'text' | 'image';
  mime: string;
  size: number;
}

// `mid`: the message's id in Ava Brain, once it is kept there (edit, ask again and copy work from it)
export type ChatLine =
  | { id: string; role: 'you'; text: string; at: number; failed?: string; mid?: number; attachments?: AttachmentMeta[] }
  | { id: string; role: 'ava'; text: string; at: number; mid?: number; tools?: ChatToolStep[] }
  // `fix`: an error his model setting fixes; the chat shows that setting under it
  | {
      id: string;
      role: 'note';
      tone: 'hold' | 'error' | 'info';
      text: string;
      at: number;
      fix?: 'model';
      mid?: undefined;
    };

export interface ChatState {
  chatId: string;
  lines: ChatLine[];
  // The chat is working on something
  working: boolean;
  // The newest answer read from Ava Brain
  seq: number;
}

// The most lines a window keeps
export const LINES_MAX = 300;

/** A conversation id Ava Brain takes (dc_ and lowercase letters and digits). */
export function newChatId(random: () => number = Math.random): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 16; i++) id += letters[Math.floor(random() * letters.length)];
  return `dc_${id}`;
}

export function emptyChat(chatId: string, seq = 0): ChatState {
  return { chatId, lines: [], working: false, seq };
}

const keep = (lines: ChatLine[]) => lines.slice(-LINES_MAX);

/** The owner's words, shown at once. */
export function addSent(
  state: ChatState,
  text: string,
  at: number,
  id: string,
  attachments: AttachmentMeta[] = [],
): ChatState {
  const line: ChatLine = { id, role: 'you', text, at, ...(attachments.length ? { attachments } : {}) };
  return { ...state, working: true, lines: keep([...state.lines, line]) };
}

/** Ava Brain did not take a message: it stays, marked, with why. */
export function markFailed(state: ChatState, id: string, why: string): ChatState {
  return {
    ...state,
    working: false,
    lines: state.lines.map(line => (line.id === id && line.role === 'you' ? { ...line, failed: why } : line)),
  };
}

/**
 * What the extension sent back for this conversation; others are left for their own window. `restarted`: Ava Brain
 * started again and numbers its answers from 1, so the window's place starts over too.
 */
export function applyReplies(state: ChatState, replies: DesktopReply[], restarted = false): ChatState {
  let next = restarted ? { ...state, seq: 0, working: false } : state;
  for (const reply of replies) {
    if (reply.seq <= next.seq) continue;
    next = { ...next, seq: reply.seq };
    if (reply.chatId !== state.chatId) continue;
    const id = `r${reply.seq}`;
    switch (reply.kind) {
      case 'working':
        next = { ...next, working: true };
        break;
      case 'answer':
        next = {
          ...next,
          working: false,
          lines: keep([...next.lines, { id, role: 'ava', text: reply.text, at: reply.at }]),
        };
        break;
      case 'needs_click':
        next = {
          ...next,
          working: false,
          lines: keep([
            ...next.lines,
            {
              id,
              role: 'note',
              tone: 'hold',
              text: `Waiting for your click in the browser's Ava panel${reply.text ? `: ${reply.text}` : ''}.`,
              at: reply.at,
            },
          ]),
        };
        break;
      case 'ask':
        next = {
          ...next,
          lines: keep([...next.lines, { id, role: 'note', tone: 'hold', text: reply.text, at: reply.at }]),
        };
        break;
      case 'error':
        next = {
          ...next,
          working: false,
          lines: keep([
            ...next.lines,
            {
              id,
              role: 'note',
              tone: 'error',
              text: reply.text || 'The chat stopped.',
              at: reply.at,
              ...(reply.fix ? { fix: reply.fix } : {}),
            },
          ]),
        };
        break;
    }
  }
  return next;
}

/** The setting the newest line asks him to fix, shown right under it in the chat; null when nothing waits on one. */
export function pendingFix(state: ChatState): 'model' | null {
  const last = state.lines.at(-1);
  return last?.role === 'note' && last.fix ? last.fix : null;
}

/** He fixed it: the note stays as it was said, without the setting under it. */
export function clearFix(state: ChatState): ChatState {
  return {
    ...state,
    lines: state.lines.map(line => (line.role === 'note' && line.fix ? { ...line, fix: undefined } : line)),
  };
}

/**
 * The newest answer and a key for it that stays unique: line ids repeat after Ava Brain restarts (it numbers its
 * answers from 1 again), so the key holds the line's place too. Used to read a new answer aloud once, and to mark the
 * one being read.
 */
export function lastAnswer(state: ChatState): { key: string; line: ChatLine } | null {
  for (let i = state.lines.length - 1; i >= 0; i--) {
    const line = state.lines[i];
    if (line.role === 'ava') return { key: lineKey(i, line), line };
  }
  return null;
}

export const lineKey = (index: number, line: ChatLine) => `${index}:${line.id}`;

/** His newest words, to ask again once the setting is fixed. */
export function lastSent(state: ChatState): string | null {
  for (let i = state.lines.length - 1; i >= 0; i--) {
    const line = state.lines[i];
    if (line.role === 'you') return line.text;
  }
  return null;
}

/** The chat kept between launches, repaired when it is not what this version writes. */
export function restoreChat(saved: unknown, fallbackId: string): ChatState {
  const raw = saved && typeof saved === 'object' ? (saved as Partial<ChatState>) : {};
  const chatId = typeof raw.chatId === 'string' && /^dc_[a-z0-9]{8,40}$/.test(raw.chatId) ? raw.chatId : fallbackId;
  const lines = Array.isArray(raw.lines)
    ? raw.lines.filter(
        (line): line is ChatLine =>
          Boolean(line) &&
          typeof line.id === 'string' &&
          typeof line.text === 'string' &&
          typeof line.role === 'string',
      )
    : [];
  // A restart forgets what was working: Ava Brain's answers are read again from where it is now
  // A setting asked for before a restart may be fixed by now: the note stays, the setting under it does not
  return {
    chatId,
    lines: keep(lines).map(line => (line.role === 'note' && line.fix ? { ...line, fix: undefined } : line)),
    working: false,
    seq: 0,
  };
}

// Ava Brain's clock and the window's are the same Mac's; this much apart still counts as the same message
const SAME_MS = 5 * 60_000;

/**
 * The chat as Ava Brain keeps it (docs/desktop-chat-parity.md), with the window's own notes (errors, asks, waits) in
 * their place by time, and words not kept there yet (sent and waiting, or not taken) after them. Where the chat's older
 * messages are summarised for the model, a note says so.
 */
export function fromStored(state: ChatState, view: ChatView): ChatState {
  const stored: ChatLine[] = view.messages.map(message =>
    message.role === 'user'
      ? {
          id: `s${message.id}`,
          role: 'you',
          text: message.text,
          at: message.at,
          mid: message.id,
          ...(message.attachments.length ? { attachments: message.attachments } : {}),
        }
      : {
          id: `s${message.id}`,
          role: 'ava',
          text: message.text,
          at: message.at,
          mid: message.id,
          tools: message.tools,
        },
  );
  const sameChat = state.chatId === view.id;
  const local = sameChat ? state.lines.filter(line => line.mid === undefined && line.id !== SUMMARY_ID) : [];
  const unmatched = local.filter(line => {
    if (line.role === 'note') return true;
    // His words or an answer Ava Brain now keeps: the kept one shows
    return !stored.some(
      kept => kept.role === line.role && kept.text === line.text && Math.abs(kept.at - line.at) < SAME_MS,
    );
  });
  const lines = [...stored, ...unmatched].sort((a, b) => a.at - b.at);
  if (view.summary) {
    const after = lines.findIndex(line => line.mid !== undefined && line.mid > view.summary!.upTo);
    const note: ChatLine = {
      id: SUMMARY_ID,
      role: 'note',
      tone: 'info',
      text: 'Ava reads the messages above as a summary, to keep this chat within her memory.',
      at: view.summary.at,
    };
    if (after >= 0) lines.splice(after, 0, note);
  }
  return { ...state, chatId: view.id, lines: keep(lines), working: sameChat ? state.working || view.busy : view.busy };
}

export const SUMMARY_ID = 'summary';

/** The newest line he can edit and send again: his last words Ava Brain keeps. */
export function lastEditable(state: ChatState): (ChatLine & { role: 'you' }) | null {
  for (let i = state.lines.length - 1; i >= 0; i--) {
    const line = state.lines[i];
    if (line.role === 'you') return line.mid !== undefined ? line : null;
  }
  return null;
}

/** The words an answer was given to, to ask again: the newest of his kept messages before it. */
export function askedBefore(state: ChatState, answer: ChatLine): (ChatLine & { role: 'you' }) | null {
  const at = state.lines.indexOf(answer);
  for (let i = at - 1; i >= 0; i--) {
    const line = state.lines[i];
    if (line.role === 'you') return line.mid !== undefined ? line : null;
  }
  return null;
}
