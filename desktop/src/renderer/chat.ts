import type { ChatToolStep, ChatView, DesktopBrowserEnded, DesktopReply, InteractionView } from '@protocol';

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
  | {
      id: string;
      role: 'you';
      text: string;
      at: number;
      failed?: string;
      mid?: number;
      attachments?: AttachmentMeta[];
      // Said aloud, written down (#434)
      voice?: true;
    }
  | { id: string; role: 'ava'; text: string; at: number; mid?: number; tools?: ChatToolStep[]; voice?: true }
  // `fix`: an error his model setting fixes; the chat shows that setting under it
  | {
      id: string;
      role: 'note';
      tone: 'hold' | 'error' | 'info';
      text: string;
      at: number;
      fix?: 'model';
      // Ava's ask as words ("Reply YES 1234"): shown only when Ava Brain keeps no record of it to make a card from
      ask?: true;
      // What one of the chat's helpers said (kept by Ava Brain): its title, shown in quotes after fixed words
      helper?: string;
      mid?: undefined;
    };

export interface ChatState {
  chatId: string;
  lines: ChatLine[];
  // The chat is working on something
  working: boolean;
  // A message he sent is waiting for its answer on the reply list; until then only that answer ends `working`
  sent?: boolean;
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
  return { ...state, working: true, sent: true, lines: keep([...state.lines, line]) };
}

/** Ava Brain did not take a message: it stays, marked, with why. */
export function markFailed(state: ChatState, id: string, why: string): ChatState {
  return {
    ...state,
    working: false,
    sent: false,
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
          lines: keep([...next.lines, { id, role: 'note', tone: 'hold', text: reply.text, at: reply.at, ask: true }]),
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
  if (!next.working && next.sent) next = { ...next, sent: false };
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
    message.from
      ? {
          // Never his bubble: a helper's words, as plain text under fixed words
          id: `s${message.id}`,
          role: 'note',
          tone: 'info',
          text: message.text,
          at: message.at,
          helper: message.from.title,
        }
      : message.role === 'user'
        ? {
            id: `s${message.id}`,
            role: 'you',
            text: message.text,
            at: message.at,
            mid: message.id,
            ...(message.attachments.length ? { attachments: message.attachments } : {}),
            ...(message.via === 'voice' ? { voice: true as const } : {}),
          }
        : {
            id: `s${message.id}`,
            role: 'ava',
            text: message.text,
            at: message.at,
            mid: message.id,
            tools: message.tools,
            ...(message.via === 'voice' ? { voice: true as const } : {}),
          },
  );
  const sameChat = state.chatId === view.id;
  const local = sameChat
    ? state.lines.filter(
        line =>
          line.mid === undefined && line.id !== SUMMARY_ID && !(line.role === 'note' && line.helper !== undefined),
      )
    : [];
  const unmatched = local.filter(line => {
    if (line.role === 'note') return true;
    // His words or an answer Ava Brain now keeps: the kept one shows
    return !stored.some(kept => kept.role === line.role && Math.abs(kept.at - line.at) < SAME_MS && same(kept, line));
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
  // Ava Brain says whether the chat is busy; only a send still waiting for its answer keeps it working regardless
  const waiting = sameChat && state.working && state.sent === true;
  return { ...state, chatId: view.id, lines: keep(lines), working: waiting || view.busy, sent: waiting };
}

export const SUMMARY_ID = 'summary';

// The words Ava Brain keeps for a message with only attachments (chats/routes.ts)
export const ATTACHED_ONLY = 'Have a look at what I attached.';
// A reply line is cut at this length; the kept answer is whole
const REPLY_CUT = 20_000;

/** Whether a kept message is the one the window shows from its send or its reply line. */
function same(kept: ChatLine, line: ChatLine): boolean {
  if (kept.text === line.text) return true;
  if (line.role === 'you' && !line.text && (line.attachments?.length ?? 0) > 0) return kept.text === ATTACHED_ONLY;
  return line.role === 'ava' && line.text.length >= REPLY_CUT && kept.text.startsWith(line.text.slice(0, 1000));
}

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

/** The chat a window of its own was opened for (#213: `?chat=dc_…`); null for the main window. */
export function windowChatId(search: string): string | null {
  const id = new URLSearchParams(search).get('chat');
  return id && /^dc_[a-z0-9]{8,40}$/.test(id) ? id : null;
}

// The main window's saved chat; a chat window's is this plus ':' and its chat id
export const CHAT_KEY = 'ava-desktop-chat';

/** Where a window keeps its chat between launches: the main window its own, each chat window by its chat. */
export const chatStorageKey = (base: string, windowChat: string | null) =>
  windowChat ? `${base}:${windowChat}` : base;

/** The chat a window starts on: a chat window always its own chat, whatever was saved; the main window its last one. */
export function startingChat(saved: unknown, fallbackId: string, windowChat: string | null): ChatState {
  const restored = restoreChat(saved, windowChat ?? fallbackId);
  return windowChat && restored.chatId !== windowChat ? emptyChat(windowChat) : restored;
}

/**
 * Ava's answer to one request the live voice sent (V7): the lines after his own line with those words, sent since
 * `since`, up to his next line. null until that line is in the chat and something came after it. A request that
 * waited behind an earlier answer is found once it is sent, so the earlier answer is never taken for it.
 */
export function repliesTo(lines: ChatLine[], request: string, since: number): string | null {
  let asked = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.role === 'you' && line.text.trim() === request && line.at >= since - 1000) {
      asked = i;
      break;
    }
  }
  if (asked < 0) return null;
  const after: string[] = [];
  for (const line of lines.slice(asked + 1)) {
    // What was said aloud around it is the conversation, not her answer to it (#434)
    if ((line.role === 'you' || line.role === 'ava') && line.voice) continue;
    if (line.role === 'you') break;
    after.push(line.text);
  }
  return after.length ? after.join('\n') : null;
}

/** What the chat shows, in order: its lines, and the requests that wait or waited for his click. */
export type PlainRow = { kind: 'line'; line: ChatLine; index: number } | { kind: 'request'; request: InteractionView };
export type ChatRow =
  | PlainRow
  // Several helper messages in a row, shown folded under "Received N messages"
  | { kind: 'helpers'; rows: { line: ChatLine; index: number }[] }
  // A browser task that ended, with its last picture (docs/agent-ui/spec.md §3.5)
  | { kind: 'browser'; ended: DesktopBrowserEnded };

const rowAt = (row: ChatRow): number =>
  row.kind === 'line'
    ? row.line.at
    : row.kind === 'request'
      ? row.request.createdAt
      : row.kind === 'helpers'
        ? row.rows[0].line.at
        : row.ended.startedAt;

/** Each ended browser task's card goes where the task started: after what he asked, before what came next. */
export function withBrowserCards(rows: ChatRow[], ended: DesktopBrowserEnded[]): ChatRow[] {
  const out = [...rows];
  for (const item of [...ended].sort((a, b) => a.startedAt - b.startedAt)) {
    const at = out.findIndex(row => rowAt(row) > item.startedAt);
    out.splice(at === -1 ? out.length : at, 0, { kind: 'browser', ended: item });
  }
  return out;
}

const fromHelper = (row: ChatRow): row is { kind: 'line'; line: ChatLine; index: number } =>
  row.kind === 'line' && row.line.role === 'note' && row.line.helper !== undefined;

/** Two or more helper messages in a row become one folded row (docs/agent-ui/spec.md §3.4). */
export function groupHelperRows(rows: PlainRow[]): ChatRow[] {
  const grouped: ChatRow[] = [];
  let run: { line: ChatLine; index: number }[] = [];
  const close = () => {
    if (run.length === 1) grouped.push({ kind: 'line', ...run[0] });
    else if (run.length) grouped.push({ kind: 'helpers', rows: run });
    run = [];
  };
  for (const row of rows) {
    if (fromHelper(row)) {
      run.push({ line: row.line, index: row.index });
      continue;
    }
    close();
    grouped.push(row);
  }
  close();
  return grouped;
}

/**
 * The chat's lines with its kept requests in their place by time (docs/agent-ui/spec.md §3.1). `requests` is null when
 * Ava Brain keeps none (an older one): then an ask stays the plain note it was sent as, and "YES <code>" answers it.
 * With records, the ask's words are left out: the card says them.
 */
export function chatRows(lines: ChatLine[], requests: InteractionView[] | null): PlainRow[] {
  const rows: PlainRow[] = [];
  const waiting = requests ? [...requests].sort((a, b) => a.createdAt - b.createdAt) : [];
  lines.forEach((line, index) => {
    while (waiting.length && waiting[0].createdAt < line.at) rows.push({ kind: 'request', request: waiting.shift()! });
    if (requests && line.role === 'note' && line.ask) return;
    rows.push({ kind: 'line', line, index });
  });
  for (const request of waiting) rows.push({ kind: 'request', request });
  return rows;
}

/**
 * The open requests he has not been told about, when the window is not in front: each is marked as told. With the
 * window in front the card itself tells him, and those are marked too, so none is announced late.
 */
export function newRequests(
  requests: InteractionView[] | null,
  told: Set<string>,
  focused: boolean,
  // The first read of a chat: what already waits there is not news
  first = false,
): InteractionView[] {
  const fresh = (requests ?? []).filter(request => request.status === 'open' && !told.has(request.id));
  for (const request of fresh) told.add(request.id);
  return focused || first ? [] : fresh;
}
