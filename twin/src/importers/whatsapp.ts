import { nameKey, normalizePhone, stripInvisible } from '../text';
import type { SeenHandle, Settings } from '../types';
import { TwinError } from '../types';
import { decodeText } from './input';
import type { Emit, ImportInput, Importer } from './input';

/**
 * WhatsApp's own "Export chat": a text file (or a zip holding one), one chat at a time. Both line shapes are read,
 * iPhone's `[03/12/2026, 14:05:22] Name: words` and Android's `03/12/2026, 14:05 - Name: words`, with either date
 * order, two- or four-digit years and 12- or 24-hour clocks. Media is noted without being opened.
 */

const HEAD =
  /^\[?(\d{1,4})[./-](\d{1,2})[./-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*([AaPp])\.?\s?[Mm]\.?)?\]?(?:\s+-\s+|\s+)([\s\S]*)$/;

const MEDIA =
  /^(?:<[^>]*omitted>|(?:image|video|audio|sticker|gif|document|contact card|video note|voice message) omitted|<attached: [^>]+>|.+\(file attached\)|(?:live )?location: https?:\S+|null)$/i;

// Lines WhatsApp wrote itself, in a person's name or in none
const SYSTEM =
  /^(?:this message was deleted\.?|you deleted this message\.?|missed (?:voice|video|group voice|group video) call.*|messages and calls are end-to-end encrypted.*|.*security code (?:with .+ )?changed.*|you(?:'|’)re now an admin|waiting for this message.*|.*disappearing messages.*)$/i;

export interface WaLine {
  // The three date numbers as written; their order is decided over the whole file
  date: [number, number, number];
  hour: number;
  minute: number;
  second: number;
  sender: string | null;
  text: string;
  kind: 'text' | 'media' | 'system';
}

export interface WaParsed {
  // `otherAt`: the time had day and month been the other way round, when both are dates; `sure`: the file settles it
  lines: (WaLine & { at: number; otherAt: number | null; sure: boolean })[];
  senders: string[];
}

function parseHead(line: string): WaLine | null {
  // Clock spaces come as narrow or non-breaking spaces; marks may sit before the bracket
  const cleaned = line.replace(/[\u202f\u00a0]/g, ' ').replace(/^[\u200e\u200f\ufeff]+/, '');
  const match = HEAD.exec(cleaned);
  if (!match) return null;
  const [, a, b, c, hh, mm, ss, half, rest] = match;
  let hour = Number(hh);
  if (half) {
    const pm = half.toLowerCase() === 'p';
    if (hour === 12) hour = pm ? 12 : 0;
    else if (pm) hour += 12;
  }
  if (hour > 23 || Number(mm) > 59) return null;
  const split = rest.indexOf(': ');
  // A sender is a short name or a number; a line of the app's own has none
  const named = split > 0 && split <= 60 && !/[\n]/.test(rest.slice(0, split));
  const sender = named ? stripInvisible(rest.slice(0, split)).trim() : null;
  const rawBody = named ? rest.slice(split + 2) : rest;
  // iPhone marks what the app wrote (placeholders, notices) with a left-to-right mark in front
  const marked = /^[‎‏]/.test(rawBody);
  const body = stripInvisible(rawBody).trim();
  let kind: WaLine['kind'] = 'text';
  if (!sender) kind = 'system';
  else if (MEDIA.test(body)) kind = 'media';
  else if (SYSTEM.test(body) || marked) kind = 'system';
  return {
    date: [Number(a), Number(b), Number(c)],
    hour,
    minute: Number(mm),
    second: ss ? Number(ss) : 0,
    sender,
    text: body,
    kind,
  };
}

type Order = 'ymd' | 'dmy' | 'mdy';
const DAY_MS = 24 * 60 * 60_000;

/**
 * How the three date numbers are ordered in this file, and whether the file settles it. When every date fits both
 * day-first and month-first, the reading that puts nothing in the future wins, then the one in which time never runs
 * backwards, then day first.
 */
function dateOrder(lines: WaLine[], now: number): { order: Order; sure: boolean } {
  if (lines.some(line => line.date[0] > 31)) return { order: 'ymd', sure: true };
  if (lines.some(line => line.date[0] > 12)) return { order: 'dmy', sure: true };
  if (lines.some(line => line.date[1] > 12)) return { order: 'mdy', sure: true };
  const wrong = (order: 'dmy' | 'mdy') => {
    let backwards = 0;
    let ahead = 0;
    let previous = -Infinity;
    for (const line of lines) {
      const at = stampOf(line, order);
      if (at < previous) backwards += 1;
      if (at > now + DAY_MS) ahead += 1;
      previous = at;
    }
    return { backwards, ahead };
  };
  const dmy = wrong('dmy');
  const mdy = wrong('mdy');
  if ((dmy.ahead === 0) !== (mdy.ahead === 0)) return { order: dmy.ahead === 0 ? 'dmy' : 'mdy', sure: false };
  return { order: mdy.backwards < dmy.backwards ? 'mdy' : 'dmy', sure: false };
}

function stampOf(line: WaLine, order: Order): number {
  const [a, b, c] = line.date;
  let year = order === 'ymd' ? a : c;
  const month = order === 'ymd' ? b : order === 'dmy' ? b : a;
  const day = order === 'ymd' ? c : order === 'dmy' ? a : b;
  if (year < 100) year += 2000;
  // The export has no zone: the times are the phone's wall clock, read as this computer's
  return new Date(year, month - 1, day, line.hour, line.minute, line.second).getTime();
}

/** The export's text as messages, oldest first as written. A line that does not start a message continues the last. */
export function parseWhatsappExport(text: string, now: number = Date.now()): WaParsed {
  const parsed: WaLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const head = parseHead(raw);
    if (head) parsed.push(head);
    else if (parsed.length && parsed[parsed.length - 1].kind === 'text') {
      parsed[parsed.length - 1].text += `\n${stripInvisible(raw)}`;
    }
  }
  const { order, sure } = dateOrder(parsed, now);
  const senders = new Set<string>();
  const lines = parsed.map(line => {
    if (line.sender && line.kind !== 'system') senders.add(line.sender);
    const words = line.text.replace(/\s*<This message was edited>\s*$/i, '').trim();
    // A date whose first two numbers could each be the month has a second reading
    const swappable = order !== 'ymd' && line.date[0] <= 12 && line.date[1] <= 12 && line.date[0] !== line.date[1];
    return {
      ...line,
      text: words,
      at: stampOf(line, order),
      otherAt: swappable ? stampOf(line, order === 'dmy' ? 'mdy' : 'dmy') : null,
      sure,
    };
  });
  return { lines, senders: [...senders] };
}

/** "WhatsApp Chat with Ada Obi.txt", "WhatsApp Chat - Ada Obi.zip" and copies of them ("… (1).zip"). */
export function chatTitle(name: string): string | null {
  const match = /^WhatsApp Chat (?:with|-) (.+?)(?:\s*\(\d+\))?(?:\.txt|\.zip)?$/i.exec(stripInvisible(name).trim());
  return match ? match[1].trim() : null;
}

const sameName = (a: string, b: string) => {
  const phoneA = normalizePhone(a);
  const phoneB = normalizePhone(b);
  if (phoneA || phoneB) return phoneA !== null && phoneA === phoneB;
  return nameKey(a) === nameKey(b) && nameKey(a) !== '';
};

export function handleFor(name: string): SeenHandle {
  return normalizePhone(name)
    ? { platform: 'whatsapp', kind: 'phone', value: name, display: name }
    : { platform: 'whatsapp', kind: 'name', value: name, display: name };
}

export interface WaChat {
  title: string | null;
  parsed: WaParsed;
}

/**
 * Which sender is the user. A name they gave wins. Otherwise only a chat named after its other person tells: the
 * sender who is not that person is the user. Anything else is left unknown rather than guessed, because a wrong guess
 * would teach the twin someone else's writing.
 */
export function whoIsMe(chat: WaChat, myNames: string[]): { me: string | null; group: boolean; known: boolean } {
  const { senders } = chat.parsed;
  const title = chat.title;
  const titled = title !== null && senders.some(sender => sameName(sender, title));
  // A chat is named after the other person: a sender with that name is them, even when the user's own name is the
  // same (or a name learned from another chat was wrong)
  const mine =
    senders.find(
      sender => myNames.some(name => sameName(name, sender)) && !(title !== null && sameName(sender, title)),
    ) ?? null;
  if (mine !== null) {
    const others = senders.filter(sender => sender !== mine);
    // Named after someone who is not the one other sender: a group in which one person spoke
    const group = others.length > 1 || (others.length === 1 && title !== null && !titled);
    return { me: mine, group, known: true };
  }
  if (senders.length > 2 || !titled) return { me: null, group: senders.length > 2, known: false };
  const other = senders.find(sender => !sameName(sender, title!)) ?? null;
  // Both sides under the chat's own name: nothing says which is the user
  if (other === null && senders.length > 1) return { me: null, group: false, known: false };
  return { me: other, group: false, known: true };
}

const looksLikeExport = (text: string) => {
  const first = text.split(/\r?\n/, 12).filter(line => line.trim());
  return first.length > 0 && first.filter(line => parseHead(line)).length >= Math.min(2, first.length);
};

async function chatsIn(input: ImportInput): Promise<WaChat[]> {
  const chats: WaChat[] = [];
  const outer = chatTitle(input.name);
  for (const file of input.files) {
    if (!/\.txt$/i.test(file)) continue;
    const base = file.split('/').pop()!;
    const folder = file.includes('/') ? file.split('/').slice(-2)[0] : null;
    const title = chatTitle(base) ?? (folder ? chatTitle(folder) : null) ?? outer;
    // Other text files in a folder are not chats: only a named export, or iPhone's _chat.txt
    if (!title && base !== '_chat.txt' && input.kind !== 'file') continue;
    const text = decodeText(await input.read(file));
    if (!looksLikeExport(text)) continue;
    chats.push({ title, parsed: parseWhatsappExport(text) });
  }
  return chats;
}

export const whatsappExport: Importer = {
  kind: 'whatsapp_export',
  label: 'WhatsApp chat export',

  async detect(input) {
    const named =
      chatTitle(input.name) !== null || input.files.some(file => chatTitle(file.split('/').pop()!) !== null);
    if (named && input.files.some(file => /\.txt$/i.test(file))) return 0.95;
    if (input.files.includes('_chat.txt') || input.files.some(file => file.endsWith('/_chat.txt'))) return 0.9;
    if (input.kind === 'file' && /\.txt$/i.test(input.name)) {
      const text = decodeText((await input.read(input.files[0])).subarray(0, 4000));
      return looksLikeExport(text) ? 0.8 : 0;
    }
    return 0;
  },

  async read(input: ImportInput, emit: Emit, settings: Settings) {
    const chats = await chatsIn(input);
    if (!chats.length) throw new TwinError('unreadable', 'No WhatsApp chat was found in that export.');
    const myNames = [...settings.myNames];
    // Chats that say who the user is go first, so a group in the same folder can use the name they taught
    const later: WaChat[] = [];
    let read = 0;
    const take = (chat: WaChat): boolean => {
      const who = whoIsMe(chat, myNames);
      if (!who.known) return false;
      if (who.me && !myNames.some(name => sameName(name, who.me!))) {
        myNames.push(who.me);
        emit.me(who.me);
      }
      const title = chat.title ?? chat.parsed.senders.find(sender => sender !== who.me) ?? 'WhatsApp chat';
      emit.conversation({
        platform: 'whatsapp',
        key: title,
        title,
        group: who.group,
        with: who.group ? undefined : handleFor(title),
      });
      for (const line of chat.parsed.lines) {
        if (!line.sender || line.kind === 'system') continue;
        const mine = who.me !== null && line.sender === who.me;
        emit.message({
          platform: 'whatsapp',
          conversation: title,
          mine,
          sender: mine || !who.group ? undefined : handleFor(line.sender),
          at: line.at,
          otherAt: line.otherAt,
          atSure: line.sure,
          text: line.text,
          kind: line.kind,
        });
      }
      read += 1;
      return true;
    };
    for (const chat of chats) if (!take(chat)) later.push(chat);
    for (const chat of later) take(chat);
    if (!read) {
      throw new TwinError(
        'needs_name',
        'Ava could not tell which side of this chat is you. Add your name as WhatsApp shows it, then import again.',
      );
    }
  },
};
