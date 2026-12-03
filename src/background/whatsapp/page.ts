/**
 * Functions that run inside the WhatsApp Web tab (chrome.scripting.executeScript). Each is self-contained
 * per CLAUDE.md: no imports, helpers or outer variables, so every one repeats its tiny `find` helper. They
 * take the selectors from the whatsapp-web skill as an argument and never hard-code the page's structure.
 * None of them sends anything except `clickSend` and `sendAttachment`, which the callers only reach after
 * the user's approval.
 */

type Sel = Record<string, string[]>;

export type WaPageState = 'logged_out' | 'loading' | 'ready' | 'chat_open' | 'invalid_number';

export interface WaProbe {
  state: WaPageState;
  header: string;
  composerText: string;
  outgoing: number;
}

/** What the tab shows right now. */
export const probePage = (arg: { sel: Sel }): WaProbe => {
  const find = (key: string, root: ParentNode = document): Element | null => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = root.querySelector(selector);
        if (found) return found;
      } catch {
        // A selector the browser does not understand: try the next
      }
    }
    return null;
  };
  const count = (key: string): number => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = document.querySelectorAll(selector).length;
        if (found) return found;
      } catch {
        // Next selector
      }
    }
    return 0;
  };
  const composer = find('composer');
  const header = find('chatHeader');
  const base = {
    header: (header?.getAttribute('title') || header?.textContent || '').trim(),
    composerText: (composer?.textContent || '').replace(/\u00a0/g, ' ').trim(),
    outgoing: count('outgoing'),
  };
  if (find('loggedOut') && !find('chatList')) return { state: 'logged_out', ...base };
  if (!composer && find('invalidNumber') && location.pathname.startsWith('/send')) {
    return { state: 'invalid_number', ...base };
  }
  if (composer) return { state: 'chat_open', ...base };
  if (find('chatList')) return { state: 'ready', ...base };
  return { state: 'loading', ...base };
};

export interface WaUnreadChat {
  name: string;
  preview: string;
  unread: string;
}

/** The chats WhatsApp marked unread in the chat list, without opening any of them. */
export const readUnreadChats = (arg: { sel: Sel; limit: number }): WaUnreadChat[] => {
  const findIn = (key: string, root: ParentNode): Element | null => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = root.querySelector(selector);
        if (found) return found;
      } catch {
        // Next selector
      }
    }
    return null;
  };
  const list = findIn('chatList', document);
  if (!list) return [];
  let rows: Element[] = [];
  for (const selector of arg.sel.chatRow ?? []) {
    try {
      rows = [...list.querySelectorAll(selector)];
    } catch {
      rows = [];
    }
    if (rows.length) break;
  }
  const out: WaUnreadChat[] = [];
  for (const row of rows) {
    const badge = findIn('rowUnread', row);
    if (!badge) continue;
    const title = findIn('rowTitle', row);
    const name = (title?.getAttribute('title') || title?.textContent || '').trim();
    if (!name) continue;
    const preview = findIn('rowPreview', row);
    out.push({
      name,
      preview: (preview?.getAttribute('title') || preview?.textContent || '').trim().slice(0, 300),
      unread: (badge.textContent || badge.getAttribute('aria-label') || '').trim().slice(0, 40),
    });
    if (out.length >= arg.limit) break;
  }
  return out;
};

/**
 * Opens a chat by its name through the search box, and waits until its header shows that name.
 * Async: chrome.scripting waits for the promise.
 */
export const openChatByName = async (arg: {
  sel: Sel;
  name: string;
}): Promise<{ ok: boolean; reason: string; header: string }> => {
  const find = (key: string, root: ParentNode = document): Element | null => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = root.querySelector(selector);
        if (found) return found;
      } catch {
        // Next selector
      }
    }
    return null;
  };
  const all = (key: string, root: ParentNode = document): Element[] => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = [...root.querySelectorAll(selector)];
        if (found.length) return found;
      } catch {
        // Next selector
      }
    }
    return [];
  };
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const wanted = norm(arg.name);
  const headerText = () => {
    const header = find('chatHeader');
    return (header?.getAttribute('title') || header?.textContent || '').trim();
  };
  if (norm(headerText()) === wanted) return { ok: true, reason: '', header: headerText() };

  const search = find('searchBox') as HTMLElement | null;
  if (!search) return { ok: false, reason: 'no_search', header: '' };
  search.focus();
  // Typed the way a person types, so the page's own handlers see it: a value set on a React-controlled <input>
  // (WhatsApp's newer search box) is undone on the next render and filters nothing
  if (search instanceof HTMLInputElement) search.select();
  else document.execCommand('selectAll', false);
  if (!document.execCommand('insertText', false, arg.name) && search instanceof HTMLInputElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(search, arg.name);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const clickRow = (row: Element) => {
    const target = (row.closest('[role="listitem"], [role="row"]') as HTMLElement | null) ?? (row as HTMLElement);
    for (const type of ['mousedown', 'mouseup', 'click']) {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
  };
  const deadline = Date.now() + 8000;
  let clicked = false;
  while (Date.now() < deadline) {
    if (!clicked) {
      const list = find('chatList') ?? document;
      const row = all('chatRow', list).find(candidate => {
        const title = find('rowTitle', candidate);
        return norm(title?.getAttribute('title') || title?.textContent || '') === wanted;
      });
      if (row) {
        clickRow(row);
        clicked = true;
      }
    }
    if (norm(headerText()) === wanted && find('composer')) return { ok: true, reason: '', header: headerText() };
    await sleep(200);
  }
  return { ok: false, reason: clicked ? 'not_opened' : 'not_found', header: headerText() };
};

export interface WaMessage {
  from: 'them' | 'me';
  text: string;
  /** The sender's name as the page writes it on the message; empty when it gives none. Never shown to the model. */
  sender?: string;
  /** "10:15, 29/11/2026" as the page writes it on the message; empty when it gives none. */
  stamp?: string;
}

/** The last messages of the open chat, oldest first. */
export const readOpenChat = (arg: { sel: Sel; limit: number }): WaMessage[] => {
  const findIn = (key: string, root: ParentNode): Element | null => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = root.querySelector(selector);
        if (found) return found;
      } catch {
        // Next selector
      }
    }
    return null;
  };
  const selectors = (arg.sel.message ?? []).join(', ');
  let nodes: Element[] = [];
  try {
    nodes = selectors ? [...document.querySelectorAll(selectors)] : [];
  } catch {
    nodes = [];
  }
  const outgoing = (arg.sel.outgoing ?? []).join(', ');
  // "[10:15, 29/11/2026] Name: " -> "10:15, 29/11/2026" and "Name"
  const preOf = (node: Element): { stamp: string; sender: string } => {
    let meta: Element | null = findIn('messageMeta', node);
    if (!meta && node.hasAttribute('data-pre-plain-text')) meta = node;
    const match = /^\s*\[([^\]]{1,40})\]\s*(?:([^:]{1,80}):)?/.exec(meta?.getAttribute('data-pre-plain-text') || '');
    return { stamp: match ? match[1].trim() : '', sender: match?.[2] ? match[2].trim() : '' };
  };
  return nodes.slice(-arg.limit).map(node => {
    const textEl = findIn('messageText', node) ?? node;
    let mine = false;
    try {
      mine = outgoing ? node.matches(outgoing) || node.closest(outgoing) !== null : false;
    } catch {
      mine = false;
    }
    return {
      from: mine ? 'me' : 'them',
      text: (textEl.textContent || '').trim().slice(0, 1000),
      ...preOf(node),
    };
  });
};

export interface WaDatedMessage extends WaMessage {
  /** The date and time WhatsApp gives the message, as the page writes it (e.g. "10:15, 29/11/2026"); may be empty. */
  stamp: string;
}

export interface WaReadBack {
  messages: WaDatedMessage[];
  /** No older messages loaded: the start of the chat (or of what WhatsApp Web keeps). */
  reachedStart: boolean;
  /** A message older than `since` came into view. */
  reachedSince: boolean;
  scrolls: number;
}

/**
 * Reads back through the open chat: scrolls its message pane up, letting WhatsApp load older messages, until it holds
 * `count` messages, or one older than `since` (YYYY-MM-DD), or nothing more loads, or `maxMs` runs out. Returns at
 * most `count` messages, oldest first; with `since`, only those from that day on. Async: chrome.scripting waits.
 */
export const readChatBack = async (arg: {
  sel: Sel;
  count: number;
  since: string | null;
  maxMs: number;
}): Promise<WaReadBack> => {
  const findIn = (key: string, root: ParentNode): Element | null => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = root.querySelector(selector);
        if (found) return found;
      } catch {
        // Next selector
      }
    }
    return null;
  };
  const nodesOf = (): Element[] => {
    const selectors = (arg.sel.message ?? []).join(', ');
    try {
      return selectors ? [...document.querySelectorAll(selectors)] : [];
    } catch {
      return [];
    }
  };
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  // "[10:15, 29/11/2026] Name: " -> "10:15, 29/11/2026"
  const preOf = (node: Element): string => {
    let meta: Element | null = findIn('messageMeta', node);
    if (!meta && node.hasAttribute('data-pre-plain-text')) meta = node;
    return meta?.getAttribute('data-pre-plain-text') || '';
  };
  const stampOf = (node: Element): string => {
    const match = /^\s*\[([^\]]{1,40})\]/.exec(preOf(node));
    return match ? match[1].trim() : '';
  };
  // ... and its "Name", for telling a group from one person (src/background/twin)
  const senderOf = (node: Element): string => {
    const match = /^\s*\[[^\]]{1,40}\]\s*([^:]{1,80}):/.exec(preOf(node));
    return match ? match[1].trim() : '';
  };
  // The day a stamp may mean, in ms: d/m/y and m/d/y both, when the numbers allow both
  const daysOf = (stamp: string): number[] => {
    const match = /(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})/.exec(stamp);
    if (!match) return [];
    const [a, b, c] = match.slice(1).map(Number);
    if (a > 999) return [Date.UTC(a, b - 1, c)];
    const year = c < 100 ? 2000 + c : c;
    const out: number[] = [];
    if (b <= 12 && a <= 31) out.push(Date.UTC(year, b - 1, a));
    if (a <= 12 && b <= 31 && a !== b) out.push(Date.UTC(year, a - 1, b));
    // A message is never from the future: a reading after tomorrow is the wrong order of day and month
    const latest = Date.now() + 86_400_000;
    const possible = out.filter(day => day <= latest);
    return possible.length ? possible : out;
  };
  const sinceMs = arg.since ? Date.parse(`${arg.since}T00:00:00Z`) : NaN;
  const hasSince = Number.isFinite(sinceMs);
  // Older than `since` only when every reading of the stamp is: an unclear date keeps reading
  const before = (stamp: string) => {
    const days = daysOf(stamp);
    return days.length > 0 && days.every(day => day < sinceMs);
  };
  const scrollerOf = (node: Element): HTMLElement | null => {
    for (let el = node.parentElement; el && el !== document.body; el = el.parentElement) {
      const overflow = getComputedStyle(el).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight) return el;
    }
    return null;
  };

  const deadline = Date.now() + arg.maxMs;
  let scrolls = 0;
  let reachedStart = false;
  let reachedSince = false;
  let stalls = 0;
  for (;;) {
    const nodes = nodesOf();
    if (nodes.length === 0) {
      reachedStart = true;
      break;
    }
    if (hasSince) {
      const oldest = nodes.map(stampOf).find(Boolean) ?? '';
      if (oldest && before(oldest)) {
        reachedSince = true;
        break;
      }
    } else if (nodes.length >= arg.count) {
      break;
    }
    if (Date.now() >= deadline) break;
    const pane = scrollerOf(nodes[0]);
    if (!pane) {
      reachedStart = true;
      break;
    }
    const countBefore = nodes.length;
    const firstBefore = nodes[0];
    pane.scrollTop = 0;
    pane.dispatchEvent(new Event('scroll'));
    scrolls++;
    // Older messages load a moment after the pane reaches its top
    let grew = false;
    const waitUntil = Math.min(Date.now() + 3000, deadline);
    while (Date.now() < waitUntil) {
      await sleep(250);
      const now = nodesOf();
      if (now.length > countBefore || now[0] !== firstBefore) {
        grew = true;
        break;
      }
    }
    if (grew) stalls = 0;
    else if (++stalls >= 2) {
      reachedStart = true;
      break;
    }
  }

  const outgoing = (arg.sel.outgoing ?? []).join(', ');
  let picked = nodesOf().map(node => {
    const textEl = findIn('messageText', node) ?? node;
    let mine = false;
    try {
      mine = outgoing ? node.matches(outgoing) || node.closest(outgoing) !== null : false;
    } catch {
      mine = false;
    }
    return {
      from: (mine ? 'me' : 'them') as 'me' | 'them',
      text: (textEl.textContent || '').trim().slice(0, 1000),
      stamp: stampOf(node),
      sender: senderOf(node),
    };
  });
  // Dates the page did not give (selectors out of date) can't filter: all that was read stays
  if (hasSince && picked.some(message => message.stamp)) {
    // From the first message on or after the day: undated ones in between (pictures, notices) stay
    const first = picked.findIndex(message => message.stamp && !before(message.stamp));
    picked = first < 0 ? [] : picked.slice(first);
  }
  return { messages: picked.slice(-arg.count), reachedStart, reachedSince, scrolls };
};

/** Puts text in the open chat's message box, replacing what is there, and leaves the box focused. Sends nothing. */
export const typeInComposer = (arg: { sel: Sel; text: string }): { ok: boolean; text: string } => {
  let composer: HTMLElement | null = null;
  for (const selector of arg.sel.composer ?? []) {
    try {
      composer = document.querySelector(selector);
    } catch {
      composer = null;
    }
    if (composer) break;
  }
  if (!composer) return { ok: false, text: '' };
  composer.focus();
  document.execCommand('selectAll', false);
  document.execCommand('delete', false);
  const lines = arg.text.split('\n');
  lines.forEach((line, index) => {
    if (index > 0) document.execCommand('insertLineBreak', false);
    if (line) document.execCommand('insertText', false, line);
  });
  return { ok: true, text: (composer.textContent || '').replace(/\u00a0/g, ' ').trim() };
};

/** Clicks the send button of the open chat. Only called after the user approved this message. */
export const clickSend = (arg: { sel: Sel }): boolean => {
  for (const selector of arg.sel.sendButton ?? []) {
    try {
      const found = document.querySelector(selector) as HTMLElement | null;
      const button = (found?.closest('button, [role="button"]') as HTMLElement | null) ?? found;
      if (button) {
        button.click();
        return true;
      }
    } catch {
      // Next selector
    }
  }
  return false;
};

/**
 * Pastes one file into the open chat, types the caption and sends it. Runs in the page's own world, so
 * WhatsApp sees an ordinary paste. Only called after the user approved the batch.
 */
export const sendAttachment = async (arg: {
  sel: Sel;
  name: string;
  type: string;
  base64: string;
  caption: string;
}): Promise<boolean> => {
  const find = (key: string): HTMLElement | null => {
    for (const selector of arg.sel[key] ?? []) {
      try {
        const found = document.querySelector(selector) as HTMLElement | null;
        if (found) return found;
      } catch {
        // Next selector
      }
    }
    return null;
  };
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const composer = find('composer');
  if (!composer) return false;
  const bytes = Uint8Array.from(atob(arg.base64), char => char.charCodeAt(0));
  const file = new File([bytes], arg.name, { type: arg.type || 'application/octet-stream' });
  const data = new DataTransfer();
  data.items.add(file);
  composer.focus();
  composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  const deadline = Date.now() + 15000;
  let caption: HTMLElement | null = null;
  while (Date.now() < deadline && !caption) {
    caption = find('mediaCaption');
    if (!caption) await sleep(250);
  }
  if (!caption) return false;
  if (arg.caption) {
    caption.focus();
    document.execCommand('insertText', false, arg.caption);
  }
  await sleep(300);
  const send = find('mediaSend');
  const button = (send?.closest('button, [role="button"]') as HTMLElement | null) ?? send;
  if (!button) return false;
  button.click();
  return true;
};
