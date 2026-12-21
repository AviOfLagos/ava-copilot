import { createHash, randomInt } from 'node:crypto';
import { constants, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  WHATSAPP_MEDIA_MAX_BYTES,
  WHATSAPP_SEND_MEDIA_MAX_BYTES,
  WHATSAPP_SEND_MIMETYPES,
  WHATSAPP_TEXT_MAX,
  WHATSAPP_VOICE_MAX_BYTES,
} from '@protocol';
import type { BlockedReport } from '../security/paths';
import type {
  WhatsAppLink,
  WhatsAppMediaKind,
  WhatsAppMediaReply,
  WhatsAppMediaRequest,
  WhatsAppMessage,
  WhatsAppNoticeKind,
  WhatsAppPresenceRequest,
  WhatsAppReaction,
  WhatsAppReactRequest,
  WhatsAppReviseRequest,
  WhatsAppSendMediaRequest,
  WhatsAppFilesRequest,
  WhatsAppFolder,
  WhatsAppFoldersRequest,
  WhatsAppGroup,
  WhatsAppGroupAdminRequest,
  WhatsAppGroupMember,
  WhatsAppGroupMessage,
  WhatsAppGroupReplyRequest,
  WhatsAppGroupsRequest,
  WhatsAppContact,
  WhatsAppGuest,
  WhatsAppGuestMessage,
  WhatsAppGuestReplyRequest,
  WhatsAppGuestsRequest,
  WhatsAppOutreachMessage,
  WhatsAppOutreachRequest,
  WhatsAppJoinCode,
  WhatsAppJoinCodesRequest,
  WhatsAppPcFile,
  WhatsAppSendFileRequest,
  WhatsAppState,
  WhatsAppAbility,
  WhatsAppStatus,
  WhatsAppVoiceRequest,
} from '@protocol';
import { privateDir } from '../config';
import { fail } from '../errors';
import type { Logger } from '../log';
import { runProcess } from '../sandbox/process';
import type { ProcessRunner } from '../sandbox/process';
import { documentText } from './documents';
import { PcFiles } from './files';
import { Guests } from './guests';
import { GroupBook } from './groups';
import { askedBy, guessWorkspace } from './group-rules';
import type { WorkspaceHint } from './group-rules';
import { Outreach } from './outreach';
import type { PendingFile } from './files';
import { numberOfJid } from './driver';
import type { WaAccount, WaDriver, WaDriverFactory, WaIncoming, WaQuote, WaRef } from './driver';
import { setAsideUnreadable } from '../data/set-aside';

/**
 * Ava on WhatsApp, in Ava Brain. One person only, the owner: the linked account's own "Message yourself"
 * chat, and the user's other number when he set one (Ava then has a number of her own). Every message from
 * any other chat is dropped before anything about it is kept: not its text, not its id, not a log line.
 * Sending goes only to the owner; a send to any other chat is refused (sendTo). The owner's messages (words,
 * links, voice notes, pictures, documents) wait in a queue the extension pulls and acks: a voice note's or
 * picture's file waits beside it until the ack, and a document is kept in whatsapp/files. Video, stickers,
 * locations and contacts get a plain answer and are not kept. While the extension has not pulled for a while,
 * the owner hears once that the browser is closed. At most `limitPerHour` messages go out in any hour,
 * whatever asks. No file name, caption or file content is ever logged.
 *
 * Ava answers like a person: "typing…" or "recording…" while she works (not in the self chat, where WhatsApp shows
 * neither), a voice note the extension made, a quote of the message she answers, reactions on his messages, and her
 * own last message edited or deleted when he says so. All of it goes only to the owner's chats; voice notes, edits
 * and deletes count toward the hour, reactions have an hourly limit of their own.
 */

export const LIMIT_PER_HOUR = 20;
// The browser counts as closed after this long without a pull
export const AWAY_AFTER_MS = 2 * 60_000;
export const QUEUE_MAX = 50;
// What the extension gets per pull
const PULL_MAX = 20;
// After a failed groups fetch, the next waits this long
const GROUPS_RETRY_MS = 60_000;
// A queued message older than this is dropped
const QUEUE_TTL_MS = 7 * 24 * 60 * 60_000;
const SEEN_MAX = 500;
const CHATS_MAX = 200;
// Her own sends show up again in the self chat (also after a restart, or when WhatsApp syncs history): each
// is remembered by id and words this long, and carries an invisible mark besides
const ECHO_MS = 30 * 24 * 60 * 60_000;
const ECHOES_MAX = 1000;
const HOUR_MS = 60 * 60_000;
// A message dated this long before the session became ready is history being synced, not something new
const HISTORY_GRACE_MS = 60_000;
// What he sent while the line was down (the Mac asleep, a dropped connection) still gets an answer when it comes
// back, unless it is older than this: a stale instruction is not carried out hours later
export const OFFLINE_MAX_MS = 12 * HOUR_MS;
export const REACTIONS_PER_HOUR = 60;
// WhatsApp lets a message be edited this long after it was sent, and deleted for everyone about this long
export const EDIT_WINDOW_MS = 15 * 60_000;
export const DELETE_WINDOW_MS = 48 * HOUR_MS;
// Her own sends kept by id (ids and times only), for "delete that" and reactions on them
const OWN_MAX = 20;
// His recent messages' words kept in memory only, never on disk, to quote them above an answer
const QUOTABLE_MAX = 100;
// Her own reaction comes back in the self chat as one of the account's: taken for hers this long after she sent it
const REACTION_ECHO_MS = 10 * 60_000;

/** Invisible (two invisible separators around a zero-width space): ends every message Ava sends. */
export const OWN_MARK = '\u2063\u200b\u2063';

export const AWAY_TEXT = "Your browser is closed, I'll answer when it opens.";
// With Ava's own model on the Mac (D7b) words are answered at once; only voice notes, pictures and files wait
export const AWAY_MEDIA_TEXT =
  "Your browser is closed, so I'll open that when it is. Written messages I can answer now.";

/** Ava Brain's own loop, when it answers his WhatsApp (D7b). */
export interface WhatsAppAssistant {
  ready(): boolean;
  approve(conversation: string, text: string): string | null;
  answer(conversation: string, text: string): Promise<string>;
  plainError(error: unknown): string;
}
// Something WhatsApp sent that Ava has no reading for at all
export const TEXT_ONLY_TEXT = 'I can only read words, voice notes, photos, documents and links for now.';
// What she has no use for yet: said in plain words, and nothing of it kept
export const NOT_YET_TEXT: Record<string, string> = {
  video: "I got your video, but I can't watch videos yet. Tell me in words what you need, or send a photo.",
  sticker: 'I got your sticker. I can only read words, voice notes, photos, documents and links for now.',
  location:
    "I got your location, but I can't use locations yet. Type the address if you want me to do something with it.",
  contact:
    "I got the contact, but I can't read contact cards yet. Type the name and number if you want me to use them.",
};
export const DOWNLOAD_FAILED_TEXT = "I couldn't download that from WhatsApp. Try sending it again.";
const NOUNS: Record<WhatsAppMediaKind, string> = { voice: 'voice note', image: 'photo', document: 'file' };
const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
export const firstFromFolderText = (name: string, folder: string, code: string) =>
  `I'd like to send you "${name}" from ${folder}. It is the first file from that folder: reply YES ${code} to allow files from ${folder}, or NO ${code}.`;
export const FILE_DECLINED_TEXT = 'OK, not sent.';
export const GUEST_WELCOME_TEXT =
  "Hi, I'm Ava. You can ask me things here and I'll answer in words. I can't do anything else for you from this chat.";
export const stoppedText = (name: string) =>
  `${name} asked Ava to stop writing to them, so she will not message them again.`;
// What of a guest's message is read by the screen (a guest can send ~64K characters)
const GUEST_SCREEN_MAX = Math.min(4000, WHATSAPP_TEXT_MAX);
const GUEST_PAUSED_ACK = 'Okay, I hear you.';

/** A guest's words, read before they are answered (docs/self-reports.md). Never called for his own chats. */
export type GuestScreen = (
  who: { guestId: string; name: string; address: string },
  text: string,
  pause: () => void,
) => Promise<{ block: true; ack: string } | { block: false }>;

export const guestJoinedText = (name: string) =>
  `"${name}" (the name they gave WhatsApp) joined as a guest with one of your join codes. They can chat with me, nothing more. Pause or remove them in the WhatsApp settings.`;

const MEDIA_NOUN = { image: 'picture', video: 'video', document: 'file' } as const;

/** Whether the first bytes are what the type says (for the types that have a mark); text has none to check. */
export function bytesAre(mimetype: string, data: Buffer): boolean {
  const ascii = (from: number, to: number) => data.subarray(from, to).toString('latin1');
  switch (mimetype) {
    case 'image/jpeg':
      return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    case 'image/png':
      return ascii(1, 4) === 'PNG';
    case 'image/webp':
      return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
    case 'video/mp4':
      return ascii(4, 8) === 'ftyp';
    case 'application/pdf':
      return ascii(0, 5) === '%PDF-';
    case 'application/zip':
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
      return ascii(0, 2) === 'PK';
    default:
      // Plain text: no NUL bytes in the first part
      return !data.subarray(0, 4096).includes(0);
  }
}

export const tooBigText = (kind: WhatsAppMediaKind, size: number) =>
  `That ${NOUNS[kind]} is ${megabytes(size)}; I can take up to ${megabytes(WHATSAPP_MEDIA_MAX_BYTES[kind])}.`;
// Kept documents beyond this much in all: the oldest go
export const FILES_MAX_BYTES = 1024 * 1024 * 1024;
// A link typed without WhatsApp's preview
const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"']+/i;
// The kind of file each WhatsApp message type is to Ava
const MEDIA_KINDS: Record<string, WhatsAppMediaKind> = { audio: 'voice', image: 'image', document: 'document' };
// A client may refuse to open a chat with a number this account has never talked to
export const FIRST_MESSAGE_TEXT =
  "WhatsApp won't let Ava write to your number first. Connect your phone in Settings › WhatsApp, then try again.";
export const CONNECTED_TEXT = "Connected. I'll answer you here.";
// The code the owner sends from his phone to say "this chat is mine" stays good this long
export const CONNECT_CODE_MS = 15 * 60_000;
// Letters and digits that cannot be mistaken for each other (no 0/O, 1/I/L)
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
// Code-like messages from other chats while a code waits: this many and the code is thrown away
export const CONNECT_MAX_MISSES = 5;
const CODE_LIKE = /^\s*AVA-/i;
const NEW_CHAT_REFUSED = /licen[cs]e|unknown_number|new number/i;
export const FORWARDED_TEXT =
  'I only act on messages you type yourself. If you want me to look at a forwarded one, tell me in your own words.';
export const NOTHING_TO_CHANGE_TEXT = 'There is no message of mine to change.';
export const NOT_MINE_TEXT = 'I can only change my own messages.';
export const EDIT_TOO_LATE_TEXT = 'WhatsApp only lets a message be edited for 15 minutes after it was sent.';
export const DELETE_TOO_LATE_TEXT = 'That message is too old for WhatsApp to delete for everyone.';
export const EDIT_VOICE_TEXT = 'A voice note can\'t be edited; say "delete that" and I\'ll send a new one.';
// Kinds that may go in quiet hours: an answer he asked for, and something waiting for his click
const ALWAYS_SENT: ReadonlySet<WhatsAppNoticeKind> = new Set(['reply', 'approval']);

interface Queued extends WhatsAppMessage {
  chatId: string;
  // Where a document is kept on the Mac
  savedAs?: string | null;
}

// A reaction of his waiting for the extension: ids, the emoji and times only
interface QueuedReaction extends WhatsAppReaction {
  chatId: string;
}

interface Saved {
  version: 1;
  // A session exists to restore when Ava Brain starts
  linked: boolean;
  number: string | null;
  selfIds: string[];
  ownerNumber: string | null;
  // Ids the owner's number goes by in @lid form, learned from a message that showed the number
  ownerAliases: string[];
  queue: Queued[];
  // Owner message ids already taken (dedupe)
  seen: string[];
  sentAt: number[];
  // Where a reply to an owner message goes, after it left the queue
  chats: { id: string; chatId: string }[];
  // Her own sends, by id ("id:…") and by words ("text:<hash>"), to never take one back as the owner's
  echoes: { key: string; at: number }[];
  // No messages first in this window, kept here too so the Mac holds to it whatever the extension does
  quietStart: string;
  quietEnd: string;
  // A send to the owner was refused until he writes to Ava's number first (FIRST_MESSAGE_TEXT)
  needsFirstMessage: boolean;
  // The code he sends from his phone to make that chat his (WhatsApp may hide his number behind a @lid id)
  connectCode: { code: string; until: number; misses?: number } | null;
  // When his last message came in and Ava's last went out (times only)
  lastInAt: number | null;
  lastOutAt: number | null;
  // Her own sends, newest last: ids, chats and times only
  own: { id: string; chatId: string; at: number; kind: 'text' | 'voice' }[];
  reactedAt: number[];
  // Answers that went, by the extension's key for each (#41): sent again after its background restarted, one is
  // skipped. Keys and times only, a day at most
  delivered: { key: string; at: number }[];
  // His reactions (and reactions taken back) waiting for the extension, like the queue
  reactions: QueuedReaction[];
}

const EMPTY: Saved = {
  version: 1,
  linked: false,
  number: null,
  selfIds: [],
  ownerNumber: null,
  ownerAliases: [],
  queue: [],
  seen: [],
  sentAt: [],
  chats: [],
  echoes: [],
  quietStart: '22:00',
  quietEnd: '07:00',
  needsFirstMessage: false,
  connectCode: null,
  lastInAt: null,
  lastOutAt: null,
  own: [],
  reactedAt: [],
  reactions: [],
  delivered: [],
};

export interface WhatsAppServiceDeps {
  dataDir: string;
  log: Logger;
  driver: WaDriverFactory;
  findBrowser: () => string | null;
  now?: () => number;
  limitPerHour?: number;
  awayAfterMs?: number;
  // Runs the Mac's own tools that read a document (see ./documents.ts)
  run?: ProcessRunner;
  // His home folder, where the folders he shares must be (tests give their own)
  home?: string;
  // His workspaces as the extension last showed them, to suggest one for a group (never to confirm it)
  workspaces?: () => WorkspaceHint[];
  // A refused protected file goes to his permission log
  blocked?: BlockedReport;
}

// On his own account her answers in a group come from him: they say whose they are
export const GROUP_ANSWER_PREFIX = 'Ava: ';

/** Words that are an Ava's answer in a group (this one's or another's): never taken as asking her. */
export function isAvaAnswer(body: string): boolean {
  return body.includes(OWN_MARK) || body.trimStart().toLowerCase().startsWith(GROUP_ANSWER_PREFIX.trim().toLowerCase());
}

// Members' ids for his settings are salted afresh each start
const MEMBER_SALT = randomInt(1, 2 ** 47).toString(36);

/** The code in an invite link he pasted ("https://chat.whatsapp.com/AbC…" or the code alone), or null. */
export function inviteCodeOf(typed: string): string | null {
  const text = typed.trim();
  const link = /^(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{16,40})\/?(?:\?.*)?$/i.exec(text);
  if (link) return link[1];
  return /^[A-Za-z0-9]{16,40}$/.test(text) ? text : null;
}

const hashOf = (text: string) =>
  createHash('sha256').update(text.replaceAll(OWN_MARK, '').trim()).digest('hex').slice(0, 32);

/** "HH:MM" to minutes since midnight, or null. */
function minutesOf(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Whether a moment is in quiet hours, which may wrap past midnight. */
export function inQuietHours(at: Date, start: string, end: string): boolean {
  const from = minutesOf(start);
  const to = minutesOf(end);
  if (from === null || to === null || from === to) return false;
  const now = at.getHours() * 60 + at.getMinutes();
  return from < to ? now >= from && now < to : now >= from || now < to;
}

// Seconds or milliseconds since the epoch, as milliseconds
const millisOf = (at: number) => (at > 0 && at < 1e12 ? at * 1000 : at);

// A message that came more than this after WhatsApp says he sent it waited somewhere (the Mac was asleep or offline)
const LATE_MS = 60_000;

/**
 * When he wrote a message, by this Mac's clock: the moment it came, unless it plainly waited, then WhatsApp's own time.
 * A "done 2" typed before a list went out is then never read against that list (the extension compares the two).
 */
const writtenAt = (messageAt: number, now: number) => {
  const sent = millisOf(messageAt);
  return sent > 0 && now - sent > LATE_MS ? sent : now;
};
const cUs = (number: string) => `${number}@c.us`;

// An answer sent under a `once` key is remembered this long, and this many at most (#41)
const DELIVERED_MS = 24 * 60 * 60_000;
const DELIVERED_MAX = 200;
const DUPLICATE = Symbol('duplicate');

export class WhatsAppService {
  private readonly dir: string;
  private readonly file: string;
  private readonly sessionDir: string;
  // A queued voice note's or picture's file, until the ack
  private readonly mediaDir: string;
  // Documents he sent, kept on the Mac
  private readonly filesDir: string;
  private readonly now: () => number;
  private readonly limit: number;
  private readonly awayAfterMs: number;
  private saved: Saved = { ...EMPTY };
  private state: WhatsAppState = 'not_linked';
  private qr: string | null = null;
  private message: string | null = null;
  // Set while a linked session's line is down and being retried (see WaEvents.reconnecting)
  private reconnect: { since: number; attempt: number; nextAt: number | null } | null = null;
  private driver: WaDriver | null = null;
  // Bumped on every start and stop, so events from a driver that was replaced are ignored
  private generation = 0;
  private lastPullAt: number;
  private awayNoticeSent = false;
  // When the extension last pulled his messages; 0 until it has, so a Mac that starts with Chrome closed is away at once
  private extensionSeenAt = 0;
  private assistant: WhatsAppAssistant | null = null;
  // Reads a guest's words first, in plain code (docs/self-reports.md): an attempt on Ava's rules pauses the guest
  private guestScreen: GuestScreen | null = null;
  // When this session first became ready: anything dated well before is synced history. Reconnects keep it, so
  // what arrived while the line was down is still new
  private readyAt: number | null = null;
  // His recent messages, to quote above an answer: in memory only, gone on a restart (the answer is then unquoted)
  private readonly quotable = new Map<string, { text: string; voiceSeconds: number | null }>();
  // A send under a `once` key still going: a second try waits for it, then is skipped if it went (#41)
  private readonly delivering = new Map<string, Promise<unknown>>();
  // Files from his folders (#204); made in init, where the folder exists
  private files: PcFiles | null = null;
  private guests: Guests | null = null;
  private groups: GroupBook | null = null;
  private outreach: Outreach | null = null;

  constructor(private readonly deps: WhatsAppServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.limit = deps.limitPerHour ?? LIMIT_PER_HOUR;
    this.awayAfterMs = deps.awayAfterMs ?? AWAY_AFTER_MS;
    this.dir = join(deps.dataDir, 'whatsapp');
    this.file = join(this.dir, 'state.json');
    this.sessionDir = join(this.dir, 'session');
    this.mediaDir = join(this.dir, 'media');
    this.filesDir = join(this.dir, 'files');
    // Until the extension pulls once, it counts as last seen when Ava Brain started
    this.lastPullAt = this.now();
  }

  /** Loads what was kept and, when a session was linked before, restores it in the background. */
  async init(): Promise<void> {
    privateDir(this.dir);
    this.files = new PcFiles(this.dir, this.now, this.deps.home, this.deps.blocked);
    this.guests = new Guests(this.dir, this.now);
    this.groups = new GroupBook(this.dir, this.now);
    this.outreach = new Outreach(this.dir, this.now);
    try {
      if (existsSync(this.file)) this.saved = { ...EMPTY, ...JSON.parse(readFileSync(this.file, 'utf8')) };
    } catch (error) {
      this.deps.log.warn('WhatsApp state could not be read; starting unlinked');
      // Set aside, so his quiet hours and linked number are not written over by the next save
      setAsideUnreadable(this.file, error);
      this.saved = { ...EMPTY };
    }
    if (this.saved.linked) void this.link().catch(() => {});
  }

  status(): WhatsAppStatus {
    return {
      state: this.state,
      qr: this.state === 'scan' ? this.qr : null,
      number: this.state === 'linked' || this.state === 'disconnected' ? this.saved.number : null,
      ownerNumber: this.saved.ownerNumber,
      message: this.message,
      queued: this.saved.queue.length,
      sentLastHour: this.recentSends().length,
      sendLimitPerHour: this.limit,
      needsFirstMessage: this.saved.needsFirstMessage && !this.phoneConnected(),
      connectCode: this.pendingCode(),
      phoneConnected: this.phoneConnected(),
      reconnect: this.state === 'linked' ? this.reconnect : null,
      lastInAt: this.saved.lastInAt,
      lastOutAt: this.saved.lastOutAt,
      abilities: this.abilities(),
    };
  }

  /**
   * What she can do on WhatsApp now: what the running driver implements, and what this service reads from the
   * owner's messages. Nothing while there is no driver. A new driver method shows up here by itself (#202).
   */
  abilities(): WhatsAppAbility[] {
    const driver = this.driver;
    if (!driver || this.state !== 'linked') return [];
    const abilities: WhatsAppAbility[] = ['send_text', 'read_voice', 'read_photo', 'read_document', 'read_link'];
    if (driver.sendVoice) abilities.push('send_voice');
    if (driver.sendImage) abilities.push('send_image');
    if (driver.sendVideo) abilities.push('send_video');
    if (driver.sendDocument) abilities.push('send_document');
    if (driver.react) abilities.push('react');
    if (driver.edit) abilities.push('edit');
    if (driver.remove) abilities.push('delete');
    if (driver.presence) abilities.push('presence');
    return abilities;
  }

  /** A chat on his phone that Ava has heard from: she can always write back there. */
  private phoneConnected(): boolean {
    return this.saved.ownerAliases.length > 0;
  }

  private pendingCode(): string | null {
    const pending = this.saved.connectCode;
    return pending && pending.until > this.now() ? pending.code : null;
  }

  /**
   * A one-time code for the owner to send from his phone to Ava's number. The chat it arrives in becomes his,
   * whatever id WhatsApp shows for it (it hides numbers behind @lid ids), and Ava answers there.
   */
  startConnect(): WhatsAppStatus {
    if (this.state !== 'linked') fail('unavailable', 'WhatsApp is not linked on your Mac.');
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    this.saved.connectCode = { code: `AVA-${code}`, until: this.now() + CONNECT_CODE_MS, misses: 0 };
    this.save();
    return this.status();
  }

  /** Starts the session again from its saved files (no new scan), e.g. when it stopped answering. */
  async restart(): Promise<WhatsAppStatus> {
    if (!this.saved.linked) return this.link();
    this.generation++;
    const driver = this.driver;
    this.driver = null;
    await driver?.stop().catch(() => {});
    return this.link();
  }

  /** Starts the session: restores a saved one, or shows a code to scan. Does nothing while one runs. */
  async link(): Promise<WhatsAppStatus> {
    if (this.driver && ['starting', 'scan', 'linked'].includes(this.state)) return this.status();
    // A session that dropped starts over from its saved files
    await this.driver?.stop().catch(() => {});
    const generation = ++this.generation;
    this.readyAt = null;
    const executablePath = this.deps.findBrowser();
    privateDir(this.sessionDir);
    const driver = this.deps.driver({ sessionDir: this.sessionDir, executablePath });
    this.driver = driver;
    this.setState('starting', null);
    const current = () => generation === this.generation;
    try {
      await driver.start({
        qr: code => {
          if (!current()) return;
          this.qr = code;
          this.setState('scan', null);
        },
        ready: account => {
          if (!current()) return;
          this.reconnect = null;
          this.onReady(account);
        },
        reconnecting: ({ attempt, nextAt }) => {
          if (!current()) return;
          this.reconnect = { since: this.reconnect?.since ?? Date.now(), attempt, nextAt };
        },
        disconnected: reason => {
          if (!current()) return;
          this.setState('disconnected', reason || 'WhatsApp disconnected.');
        },
        failed: message => {
          if (!current()) return;
          this.qr = null;
          this.setState('failed', message);
          this.driver = null;
          void driver.stop().catch(() => {});
        },
        groupMembers: update => {
          if (current()) this.groups?.memberChange(update.chatId, update.action, update.count);
        },
        contacts: contacts => {
          if (current()) this.outreach?.learn(contacts);
        },
        message: message => {
          if (!current()) return;
          void this.onMessage(message).catch(error =>
            this.deps.log.warn('A WhatsApp message could not be handled', { error: (error as Error).name }),
          );
        },
      });
    } catch (error) {
      if (current()) {
        this.driver = null;
        this.setState('failed', (error as Error).message?.slice(0, 300) || 'WhatsApp could not start.');
      }
      void driver.stop().catch(() => {});
    }
    return this.status();
  }

  /** Ends the session on this Mac and forgets everything: the session files, the queue, the owner. */
  async unlink(): Promise<WhatsAppStatus> {
    this.generation++;
    const driver = this.driver;
    this.driver = null;
    // Off the phone's Linked devices too, so nothing is left behind there
    await driver?.logout?.().catch(() => {});
    await driver?.stop().catch(() => {});
    rmSync(this.sessionDir, { recursive: true, force: true });
    // Files waiting in the queue go with it; documents already kept stay his
    rmSync(this.mediaDir, { recursive: true, force: true });
    this.saved = { ...EMPTY };
    this.save();
    this.guests?.clear();
    this.groups?.clear();
    this.outreach?.clear();
    this.qr = null;
    this.readyAt = null;
    this.setState('not_linked', null);
    return this.status();
  }

  /** The user's other number (Ava has her own), or null for the linked account's own chat only. */
  setOwner(number: string | null): WhatsAppStatus {
    const next = number && number !== this.saved.number ? number : null;
    if (next !== this.saved.ownerNumber) {
      // His own chat is never a guest's as well
      if (next) this.guests?.forgetChat(cUs(next));
      this.saved.ownerNumber = next;
      this.saved.ownerAliases = [];
      this.saved.needsFirstMessage = false;
      this.saved.connectCode = null;
      // What came from a chat that is no longer the owner's goes: it must not be answered or acted on
      this.dropMedia(this.saved.queue.filter(item => !this.isOwnerChat(item.chatId)));
      this.saved.queue = this.saved.queue.filter(item => this.isOwnerChat(item.chatId));
      this.saved.chats = this.saved.chats.filter(item => this.isOwnerChat(item.chatId));
      this.saved.own = this.saved.own.filter(item => this.isOwnerChat(item.chatId));
      this.saved.reactions = this.saved.reactions.filter(item => this.isOwnerChat(item.chatId));
      this.quotable.clear();
      this.save();
    }
    return this.status();
  }

  /** Quiet hours: only answers and approvals go out in them. */
  setQuietHours(start: string, end: string): WhatsAppStatus {
    if (minutesOf(start) === null || minutesOf(end) === null) fail('invalid', 'Quiet hours are times like 22:00.');
    this.saved.quietStart = start;
    this.saved.quietEnd = end;
    this.save();
    return this.status();
  }

  /** The owner's messages waiting for the extension, oldest first. Pulling is how the browser says it is open. */
  pull(): WhatsAppMessage[] {
    this.lastPullAt = this.now();
    this.extensionSeenAt = this.now();
    this.awayNoticeSent = false;
    this.dropExpired();
    return this.saved.queue.slice(0, PULL_MAX).map(({ id, text, at, kind, media, link, quotedId }) => ({
      id,
      text,
      at,
      kind: kind ?? 'text',
      media: media ?? null,
      link: link ?? null,
      quotedId: quotedId ?? null,
    }));
  }

  /** His reactions waiting for the extension, oldest first: which message, which emoji (or none: taken back). */
  pullReactions(): WhatsAppReaction[] {
    this.dropExpired();
    return this.saved.reactions.slice(0, PULL_MAX).map(({ id, targetId, emoji, at }) => ({ id, targetId, emoji, at }));
  }

  /**
   * A queued message's file for the extension: a voice note or picture as its bytes, a document as its text (read
   * on the Mac). Only while the message waits in the queue, which holds the owner's messages alone.
   */
  async media(request: WhatsAppMediaRequest): Promise<WhatsAppMediaReply> {
    const item = this.saved.queue.find(queued => queued.id === request.id);
    if (!item?.media) fail('not_found', 'That message has no file waiting.');
    const { mediaType, size, name } = item.media;
    if (request.as === 'text') {
      if (item.kind !== 'document' || !item.savedAs) fail('invalid', 'Only a document is read as text.');
      const read = await documentText(item.savedAs, name, mediaType, { run: this.deps.run ?? runProcess }).catch(
        () => ({ text: null, truncated: false }),
      );
      return {
        ok: true,
        mediaType,
        size,
        data: null,
        text: read.text,
        truncated: read.truncated,
        savedAs: item.savedAs,
      };
    }
    if (item.kind === 'document') fail('invalid', 'A document is read as text.');
    const bytes = await readFile(this.mediaFile(item.id)).catch(() => null);
    if (!bytes) fail('not_found', 'That file is no longer on the Mac.');
    return { ok: true, mediaType, size, data: bytes.toString('base64'), text: null, truncated: false, savedAs: null };
  }

  /** The extension took these messages into a chat. */
  ack(ids: string[]): void {
    if (!ids.length) return;
    const taken = new Set(ids);
    const before = this.saved.queue.length;
    for (const item of this.saved.queue) {
      if (taken.has(item.id)) this.saved.chats.push({ id: item.id, chatId: item.chatId });
    }
    this.saved.chats = this.saved.chats.slice(-CHATS_MAX);
    this.dropMedia(this.saved.queue.filter(item => taken.has(item.id)));
    this.saved.queue = this.saved.queue.filter(item => !taken.has(item.id));
    const reactions = this.saved.reactions.length;
    this.saved.reactions = this.saved.reactions.filter(item => !taken.has(item.id));
    if (this.saved.queue.length !== before || this.saved.reactions.length !== reactions) this.save();
  }

  /**
   * Sends to the owner: to the chat `replyTo` came from, else the owner's own number, else the self chat. Returns
   * the id of the message that went out (null when the client gave none), so a task list can be matched later.
   */
  async send(request: {
    text: string;
    kind: WhatsAppNoticeKind;
    replyTo?: string;
    quote?: boolean;
    once?: string;
  }): Promise<{ status: WhatsAppStatus; messageId: string | null; duplicate: boolean }> {
    const sent = await this.onceOnly(request.once, () => {
      const chatId = this.answerChat(request);
      return this.sendTo(chatId, request.text, { quote: this.quoteOf(request, chatId) });
    });
    if (sent === DUPLICATE) return { status: this.status(), messageId: null, duplicate: true };
    return { status: this.status(), messageId: sent, duplicate: false };
  }

  /**
   * Sends once per key (#41). The extension's background can stop after Ava Brain sent an answer but before it
   * heard so; it then sends the same answer again under the same key, maybe in words where the first was a voice
   * note. That second send is skipped when the first went, and waits first when the first is still going (its
   * background stopping does not stop the send here). A send that failed is not remembered, so the next try goes.
   */
  private async onceOnly<T>(key: string | undefined, send: () => Promise<T>): Promise<T | typeof DUPLICATE> {
    if (!key) return send();
    for (let busy = this.delivering.get(key); busy; busy = this.delivering.get(key)) await busy.catch(() => {});
    if (this.deliveredKeys().has(key)) return DUPLICATE;
    const attempt = send();
    this.delivering.set(key, attempt);
    try {
      const result = await attempt;
      this.saved.delivered = [...this.recentDelivered(), { key, at: this.now() }].slice(-DELIVERED_MAX);
      this.save();
      return result;
    } finally {
      if (this.delivering.get(key) === attempt) this.delivering.delete(key);
    }
  }

  private recentDelivered(): Saved['delivered'] {
    const since = this.now() - DELIVERED_MS;
    return (this.saved.delivered ?? []).filter(item => item.at > since);
  }

  private deliveredKeys(): Set<string> {
    return new Set(this.recentDelivered().map(item => item.key));
  }

  /** A voice note the extension made (Ogg/Opus), to the same chat an answer in words would go to. */
  async sendVoice(request: Omit<WhatsAppVoiceRequest, 'requestId'>): Promise<WhatsAppStatus> {
    const { once, ...rest } = request;
    await this.onceOnly(once, () => this.voiceNow(rest));
    return this.status();
  }

  private async voiceNow(request: Omit<WhatsAppVoiceRequest, 'requestId' | 'once'>): Promise<void> {
    const chatId = this.answerChat(request);
    const driver = this.ready(chatId);
    if (!driver.sendVoice) fail('unavailable', 'This WhatsApp client cannot send voice notes.');
    const audio = Buffer.from(request.audio, 'base64');
    if (audio.length > WHATSAPP_VOICE_MAX_BYTES) fail('invalid', 'That voice note is too long to send.');
    if (!isOggOpus(audio)) fail('invalid', 'A voice note must be Ogg/Opus.');
    const quote = this.quoteOf(request, chatId);
    await this.deliver(chatId, 'voice', () =>
      driver.sendVoice!(chatId, { audio, seconds: request.seconds, waveform: request.waveform }, { quote }),
    );
  }

  /**
   * A picture, a short video or a file, to the same chat an answer in words would go to (#204). The bytes must be
   * what the type says, and no bigger than WHATSAPP_SEND_MEDIA_MAX_BYTES; counted like any send.
   */
  async sendMedia(request: Omit<WhatsAppSendMediaRequest, 'requestId'>): Promise<WhatsAppStatus> {
    const chatId = this.answerChat(request);
    const driver = this.ready(chatId);
    const noun = MEDIA_NOUN[request.media];
    const send =
      request.media === 'image' ? driver.sendImage : request.media === 'video' ? driver.sendVideo : driver.sendDocument;
    if (!send) fail('unavailable', `This WhatsApp client cannot send ${noun}s.`);
    const data = Buffer.from(request.data, 'base64');
    if (data.length > WHATSAPP_SEND_MEDIA_MAX_BYTES[request.media]) {
      fail('invalid', `That ${noun} is too big to send on WhatsApp.`);
    }
    if (!WHATSAPP_SEND_MIMETYPES[request.media].includes(request.mimetype) || !bytesAre(request.mimetype, data)) {
      fail('invalid', `That is not a ${noun} WhatsApp can show.`);
    }
    const quote = this.quoteOf(request, chatId);
    const caption = request.caption?.trim() || undefined;
    await this.deliver(chatId, null, () =>
      send.call(driver, chatId, { data, mimetype: request.mimetype, caption, fileName: request.fileName }, { quote }),
    );
    return this.status();
  }

  // ── Files from his folders (#204) ──

  private pcFiles(): PcFiles {
    if (!this.files) fail('unavailable', 'Ava Brain is still starting.');
    return this.files;
  }

  folders(request: WhatsAppFoldersRequest): WhatsAppFolder[] {
    const files = this.pcFiles();
    if (request.action === 'add') return files.add(request.path ?? '');
    if (request.action === 'remove') return files.remove(request.path ?? '');
    return files.list();
  }

  findFiles(request: WhatsAppFilesRequest): WhatsAppPcFile[] {
    return this.pcFiles().find(request.query, request.sinceHours ?? null);
  }

  /**
   * A file Ava found in his folders, to his chat. The first from a folder is not sent: he is asked in the chat, and
   * his typed "yes" sends it (see `onMessage`); `asked` says so.
   */
  async sendFile(
    request: Omit<WhatsAppSendFileRequest, 'requestId'>,
  ): Promise<{ status: WhatsAppStatus; sent: boolean; asked: boolean }> {
    const chatId = this.answerChat(request);
    this.ready(chatId);
    const files = this.pcFiles();
    const file = files.resolve(request.fileId);
    if (!file.confirmed) {
      const code = files.newCode();
      // Asked first: a file is held only once the question reached him
      await this.sendTo(chatId, firstFromFolderText(file.name, files.shownFolder(file.folder), code));
      files.hold({
        code,
        fileId: request.fileId,
        folder: file.folder,
        name: file.name,
        chatId,
        ...(request.caption ? { caption: request.caption } : {}),
        ...(request.replyTo ? { replyTo: request.replyTo } : {}),
      });
      return { status: this.status(), sent: false, asked: true };
    }
    await this.sendFileNow({ fileId: request.fileId, chatId, caption: request.caption, replyTo: request.replyTo });
    return { status: this.status(), sent: true, asked: false };
  }

  private async sendFileNow(pending: Pick<PendingFile, 'fileId' | 'chatId' | 'caption' | 'replyTo'>): Promise<void> {
    const driver = this.ready(pending.chatId);
    const file = this.pcFiles().resolve(pending.fileId);
    // A picture or a video the client cannot send as one still goes as a file
    let media = file.media;
    if ((media === 'image' && !driver.sendImage) || (media === 'video' && !driver.sendVideo)) media = 'document';
    const send = media === 'image' ? driver.sendImage : media === 'video' ? driver.sendVideo : driver.sendDocument;
    if (!send) fail('unavailable', 'This WhatsApp client cannot send files.');
    // Opened without following a link swapped in since it was checked
    const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let data: Buffer;
    try {
      if (!(await handle.stat()).isFile()) fail('invalid', 'That is not a file.');
      data = await handle.readFile();
    } finally {
      await handle.close();
    }
    if (data.length > WHATSAPP_SEND_MEDIA_MAX_BYTES[media])
      fail('invalid', 'That file is too big to send on WhatsApp.');
    if (!bytesAre(file.mimetype, data)) fail('invalid', 'That file is not what its name says.');
    const quote = this.quoteOf({ replyTo: pending.replyTo, quote: true }, pending.chatId);
    const caption = pending.caption?.trim() || undefined;
    await this.deliver(pending.chatId, null, () =>
      send.call(driver, pending.chatId, { data, mimetype: file.mimetype, caption, fileName: file.name }, { quote }),
    );
  }

  /** His typed answer to "may I send files from …?": true when it was one, and it is handled here. */
  private async fileAnswer(text: string, chatId: string): Promise<boolean> {
    const answer = this.files?.answer(text, chatId) ?? null;
    if (!answer) return false;
    if (answer === 'declined') {
      await this.sendTo(chatId, FILE_DECLINED_TEXT).catch(() => {});
      return true;
    }
    try {
      await this.sendFileNow(answer);
    } catch (error) {
      await this.sendTo(chatId, `The file could not be sent: ${(error as Error).message}`).catch(() => {});
    }
    return true;
  }

  /**
   * Shows "typing…" or "recording…" in the chat an answer goes to, or stops. Not in the self chat (WhatsApp shows it
   * to no one there), and never to any chat but his.
   */
  async presence(request: WhatsAppPresenceRequest): Promise<WhatsAppStatus> {
    const chatId = (request.replyTo && this.chatOf(request.replyTo)) || this.defaultChat();
    if (!chatId || this.isSelfChat(chatId)) return this.status();
    if (!this.isOwnerChat(chatId)) fail('forbidden', 'Ava only sends WhatsApp messages to you.');
    const driver = this.driver;
    if (!driver?.presence || this.state !== 'linked') return this.status();
    await driver
      .presence(chatId, request.state)
      .catch(error => this.deps.log.warn('WhatsApp presence failed', { error: (error as Error).name }));
    return this.status();
  }

  /**
   * A reaction on one of his messages or one of hers (by id), or on her own last message. Only in his chats; at most
   * REACTIONS_PER_HOUR in any hour.
   */
  async react(request: Omit<WhatsAppReactRequest, 'requestId'>): Promise<WhatsAppStatus> {
    const target = this.refOf(request.messageId);
    if (!target) fail('not_found', NOTHING_TO_CHANGE_TEXT);
    if (!this.isOwnerChat(target.chatId)) fail('forbidden', 'Ava only sends WhatsApp messages to you.');
    const driver = this.driver;
    if (!driver?.react || this.state !== 'linked') fail('unavailable', 'WhatsApp is not linked on your Mac.');
    const since = this.now() - HOUR_MS;
    const recent = this.saved.reactedAt.filter(at => at > since);
    if (recent.length >= REACTIONS_PER_HOUR) {
      fail('rate_limit', `Ava has reacted ${REACTIONS_PER_HOUR} times in the last hour.`, {
        retryAfterMs: recent[0] + HOUR_MS - this.now(),
      });
    }
    // Her reaction comes back in the self chat as the account's own: never taken for his
    this.remember(`react:${target.id}:${request.emoji}`);
    await driver.react(target, request.emoji);
    this.saved.reactedAt = [...recent, this.now()];
    this.save();
    return this.status();
  }

  /**
   * Her own last message (or the one of hers he quoted) edited, words only and within 15 minutes, or deleted for
   * everyone, when he says so.
   */
  async revise(request: Omit<WhatsAppReviseRequest, 'requestId'>): Promise<WhatsAppStatus> {
    const last = request.messageId ? this.saved.own.find(item => item.id === request.messageId) : this.saved.own.at(-1);
    if (!last) fail('not_found', request.messageId ? NOT_MINE_TEXT : NOTHING_TO_CHANGE_TEXT);
    if (!this.isOwnerChat(last.chatId)) fail('forbidden', 'Ava only changes her messages to you.');
    const driver = this.ready(last.chatId);
    const ref: WaRef = { chatId: last.chatId, id: last.id, fromMe: true };
    const age = this.now() - last.at;
    if (request.action === 'delete') {
      if (age > DELETE_WINDOW_MS) fail('invalid', DELETE_TOO_LATE_TEXT);
      if (!driver.remove) fail('unavailable', 'This WhatsApp client cannot delete messages.');
      await this.deliver(last.chatId, null, async () => {
        await driver.remove!(ref);
        return null;
      });
      this.saved.own = this.saved.own.filter(item => item.id !== last.id);
      this.save();
      return this.status();
    }
    if (last.kind !== 'text') fail('invalid', EDIT_VOICE_TEXT);
    if (age > EDIT_WINDOW_MS) fail('invalid', EDIT_TOO_LATE_TEXT);
    if (!driver.edit) fail('unavailable', 'This WhatsApp client cannot edit messages.');
    const body = bodyOf(request.text ?? '');
    if (!body) fail('invalid', 'There is nothing to send.');
    this.remember(`text:${hashOf(body)}`);
    await this.deliver(last.chatId, null, async () => {
      await driver.edit!(ref, `${body}${OWN_MARK}`);
      return null;
    });
    return this.status();
  }

  /**
   * The only way words are sent. Refuses any chat that is not the owner's, whoever asks, and holds to the
   * hourly limit.
   */
  async sendTo(chatId: string, text: string, options: { quote?: WaQuote } = {}): Promise<string | null> {
    const driver = this.ready(chatId);
    const body = bodyOf(text);
    if (!body) fail('invalid', 'There is nothing to send.');
    this.remember(`text:${hashOf(body)}`);
    return this.deliver(chatId, 'text', () => driver.sendText(chatId, `${body}${OWN_MARK}`, options));
  }

  /** The driver, when a send to this chat may go now: his chat only, linked, and under the hourly limit. */
  private ready(chatId: string): WaDriver {
    if (!this.isOwnerChat(chatId)) fail('forbidden', 'Ava only sends WhatsApp messages to you.');
    const driver = this.driver;
    if (!driver || this.state !== 'linked') fail('unavailable', 'WhatsApp is not linked on your Mac.');
    const recent = this.recentSends();
    if (recent.length >= this.limit) {
      const retryAfterMs = recent[0] + HOUR_MS - this.now();
      fail('rate_limit', `Ava has sent ${this.limit} WhatsApp messages in the last hour.`, { retryAfterMs });
    }
    return driver;
  }

  /**
   * Sends one thing that counts toward the hour (checked by `ready` first) and keeps its id as her own, so it is
   * never taken back as his and "delete that" finds it. `kind` null: an edit or delete, kept as nothing new.
   */
  private async deliver(
    chatId: string,
    kind: 'text' | 'voice' | null,
    attempt: () => Promise<string | null>,
  ): Promise<string | null> {
    this.saved.sentAt = [...this.recentSends(), this.now()];
    this.save();
    let id: unknown;
    try {
      id = await attempt();
    } catch (error) {
      // A send that did not go out does not count toward the hour
      this.saved.sentAt = this.saved.sentAt.slice(0, -1);
      // The client's own code and outcome only: never the text or the chat
      const { code, outcome } = (error ?? {}) as { code?: unknown; outcome?: unknown };
      this.deps.log.warn('WhatsApp send failed', {
        code: typeof code === 'string' ? code.slice(0, 40) : null,
        outcome: typeof outcome === 'string' ? outcome.slice(0, 20) : null,
        chat: chatId.split('@')[1] ?? null,
      });
      if (!this.isSelfChat(chatId) && this.isOwnerChat(chatId) && NEW_CHAT_REFUSED.test(errorText(error))) {
        this.saved.needsFirstMessage = true;
        this.save();
        fail('forbidden', FIRST_MESSAGE_TEXT);
      }
      this.save();
      throw error;
    }
    this.saved.lastOutAt = this.now();
    if (typeof id === 'string' && id) {
      this.remember(`id:${id}`);
      if (kind) this.saved.own = [...this.saved.own, { id, chatId, at: this.now(), kind }].slice(-OWN_MAX);
    }
    this.save();
    return typeof id === 'string' && id ? id : null;
  }

  async stop(): Promise<void> {
    this.generation++;
    const driver = this.driver;
    this.driver = null;
    await driver?.stop().catch(() => {});
  }

  // ── Receiving ──

  private onReady(account: WaAccount): void {
    const number = numberOfJid(account.number) ?? account.number.replace(/[^0-9]/g, '');
    // A different account than the one linked before: nothing of the old one carries over
    if (this.saved.number && this.saved.number !== number) {
      this.saved = { ...EMPTY };
      this.guests?.clear();
      this.groups?.clear();
      this.outreach?.clear();
    }
    this.saved.linked = true;
    this.saved.number = number || null;
    this.saved.selfIds = [...new Set([...(number ? [cUs(number)] : []), ...account.selfIds])];
    if (this.saved.ownerNumber === number) this.saved.ownerNumber = null;
    this.save();
    this.readyAt ??= this.now();
    this.qr = null;
    this.setState('linked', null);
  }

  /** From D7b his written messages are answered by Ava Brain's own loop when it has a model; the rest still waits. */
  setAssistant(assistant: WhatsAppAssistant): void {
    this.assistant = assistant;
  }

  setGuestScreen(screen: GuestScreen): void {
    this.guestScreen = screen;
  }

  /** The words people other than him are written with, for Ava Brain's own send tool (always after his code). */
  findPeople(query: string): WhatsAppContact[] {
    return this.outreachBook().find(query);
  }

  /** His WhatsApp in Ava Brain's own loop: one conversation, whichever of his chat ids a message came on. */
  static readonly CONVERSATION = 'wa:owner';

  /** A message to him, in the chat he last wrote from (Ava Brain's asks and notices). */
  async sendToOwner(text: string): Promise<void> {
    const chatId = this.defaultChat();
    if (!chatId) fail('unavailable', 'WhatsApp has no chat with you yet.');
    await this.sendTo(chatId, text);
  }

  /**
   * His written words, answered here while the browser is away (with it open, the extension answers as before, with
   * its voice, files, edits and quotes). Not awaited, so his "YES <code>" can come in while a turn waits for it.
   */
  private answerHere(chatId: string, words: string): boolean {
    const conversation = WhatsAppService.CONVERSATION;
    const approval = this.assistant?.approve(conversation, words) ?? null;
    if (approval) {
      void this.sendTo(chatId, approval).catch(() => {});
      return true;
    }
    if (!this.assistant?.ready()) return false;
    // The extension pulled lately: it answers, as before
    if (this.extensionSeenAt && this.now() - this.extensionSeenAt <= this.awayAfterMs) return false;
    // Words that were left for the extension before it went away are answered now, with these
    const left = this.saved.queue.filter(item => item.kind === 'text' || item.kind === 'link');
    if (left.length) {
      this.saved.queue = this.saved.queue.filter(item => !left.includes(item));
      this.save();
      words = [...left.map(item => item.text), words].join('\n\n').slice(0, WHATSAPP_TEXT_MAX);
    }
    const assistant = this.assistant;
    // "typing…" while the model works, in his chat with Ava's number (not his note-to-self)
    if (!this.isSelfChat(chatId) && this.state === 'linked') {
      void this.driver?.presence?.(chatId, 'composing').catch(() => {});
    }
    void assistant
      .answer(conversation, words)
      .then(answer => this.sendTo(chatId, answer))
      .catch(error => this.sendTo(chatId, assistant.plainError(error)))
      .catch(() => {});
    return true;
  }

  /** Keeps an owner's message (and its file); drops everything else without keeping a trace of it. */
  async onMessage(message: WaIncoming): Promise<void> {
    // WhatsApp's own bookkeeping (key shares, settings, receipts): never something he said, never answered
    if (message.type === 'system') return;
    if (await this.connectFrom(message)) return;
    // A reaction goes through the same owner check as words: one from anyone else, or in any other chat, is
    // dropped here before anything about it is kept
    const chatId = this.ownerChatFor(message);
    if (!chatId) {
      return message.isGroup || message.chatId.endsWith('@g.us') ? this.fromGroup(message) : this.fromOthers(message);
    }
    if (message.type === 'reaction') return this.takeReaction(message, chatId);
    if (this.isEcho(message)) return;
    // History synced at link or after a restart is not something he just said
    const at = millisOf(message.at);
    if (!this.isNew(at)) return;
    if (this.saved.seen.includes(message.id)) return;
    this.saved.seen = [...this.saved.seen, message.id].slice(-SEEN_MAX);
    // Someone else's words, voice or files he passed on are never taken as his instructions
    if (message.forwarded) {
      this.save();
      await this.sendTo(chatId, FORWARDED_TEXT).catch(() => {});
      return;
    }
    // He wrote to Ava's number, so the chat exists and her sends to him go through now
    if (!this.isSelfChat(chatId)) {
      this.saved.needsFirstMessage = false;
      this.learnChat(chatId);
    }
    this.saved.lastInAt = this.now();
    this.save();
    // "yes" to a file waiting for his folder: answered here, never queued for a model
    if (message.type === 'chat' && (await this.fileAnswer(message.body, chatId))) return;
    if (
      message.type === 'chat' &&
      message.body.trim() &&
      this.answerHere(chatId, message.body.trim().slice(0, WHATSAPP_TEXT_MAX))
    ) {
      return;
    }
    const item = await this.itemOf(message, chatId);
    if (!item) return;
    this.quotable.set(item.id, {
      text: item.text,
      voiceSeconds: item.kind === 'voice' ? Math.round(item.media?.seconds ?? 0) : null,
    });
    while (this.quotable.size > QUOTABLE_MAX) this.quotable.delete(this.quotable.keys().next().value!);
    this.dropExpired();
    const queue = [...this.saved.queue, item];
    this.dropMedia(queue.slice(0, -QUEUE_MAX));
    this.saved.queue = queue.slice(-QUEUE_MAX);
    this.save();
    if (this.now() - this.lastPullAt > this.awayAfterMs && !this.awayNoticeSent) {
      this.awayNoticeSent = true;
      await this.sendTo(chatId, this.assistant?.ready() ? AWAY_MEDIA_TEXT : AWAY_TEXT).catch(() => {});
    }
  }

  /**
   * A message in a chat that is not his (#205). A guest's words wait in the guests' queue; someone who sends one of
   * his join codes, exactly, becomes a guest and he is told; anyone else gets nothing, and nothing of it is kept.
   */
  private async fromOthers(message: WaIncoming): Promise<void> {
    const guests = this.guests;
    if (!guests || message.fromMe || message.isGroup || message.type !== 'chat') return;
    if (/@(g\.us|broadcast|newsletter)$/.test(message.chatId) || this.isSelfChat(message.chatId)) return;
    // Guests keep their own "seen": nothing of theirs pushes his out of his
    if (!this.isNew(millisOf(message.at))) return;
    const guest = guests.of(message.chatId);
    if (guest) {
      // What is screened is exactly what is queued: nothing past the screen's reach reaches the model
      const words = message.body.trim().slice(0, GUEST_SCREEN_MAX);
      if (!guest.paused && this.guestScreen) {
        // Paused the moment it is decided, so the next message in a burst is already dropped
        let paused = false;
        const pause = () => {
          if (paused) return;
          paused = true;
          guests.manage('pause', guest.id);
        };
        const number = message.senderNumber ?? numberOfJid(message.chatId);
        const verdict = await this.guestScreen(
          { guestId: guest.id, name: guest.name, address: number ? `+${number}` : `WhatsApp id ${message.chatId}` },
          words,
          pause,
        ).catch(() => ({ block: false as const }));
        if (verdict.block || paused) {
          pause();
          // A calm word back, nothing about why; nothing of theirs is queued
          // Within the guests' own hourly sends, like any word to a guest
          if (guests.canWelcome()) {
            await this.sendToGuest(guest.chatId, verdict.block ? verdict.ack : GUEST_PAUSED_ACK)
              .then(() => guests.sent(guest.id))
              .catch(() => {});
          }
          return;
        }
      }
      guests.take(guest, message.id, words);
      return;
    }
    // Someone Ava wrote to for him lately (#206): their words go to him, and "stop" means stop
    const person = this.outreach?.relayOf(message.senderNumber ?? numberOfJid(message.chatId));
    if (person) {
      // On his own account their words are already in his WhatsApp: only a "stop" is kept, nothing relayed
      const taken = this.outreach!.take(person, message.id, message.body, millisOf(message.at), {
        relay: Boolean(this.saved.ownerNumber),
      });
      const owner = this.defaultChat();
      if (taken === 'stop' && owner) await this.sendTo(owner, stoppedText(person.name)).catch(() => {});
      return;
    }
    if (message.forwarded) return;
    const joined = guests.join(message.chatId, message.body, message.senderName);
    if (!joined) return;
    guests.take(joined, message.id, '');
    if (guests.canWelcome()) {
      await this.sendToGuest(joined.chatId, GUEST_WELCOME_TEXT)
        .then(() => guests.sent(null))
        .catch(() => {});
    }
    const owner = this.defaultChat();
    if (owner) await this.sendTo(owner, guestJoinedText(joined.name)).catch(() => {});
  }

  /** Ava is linked to his own account (no phone of his set): in a group she is him. */
  ownAccount(): boolean {
    return !this.saved.ownerNumber;
  }

  /**
   * A message in a group (#20): nothing at all unless he turned the group on. Then it is counted, and kept for an
   * answer when it asks Ava (an @mention of her, her name, a reply to her) or the group answers people; no one there
   * instructs her, him included. On his own account an @mention of the account is of him, so only her name or a
   * reply to her calls her, and his own messages there are read too (never her own, which carry OWN_MARK), but
   * answered only when they ask her: a group set to answer people never answers him unasked. Any message that is
   * an Ava's answer (OWN_MARK, or "Ava:" first), whoever sent it, is dropped, so two Avas in a group never loop.
   */
  private fromGroup(message: WaIncoming): void {
    const groups = this.groups;
    const group = groups?.onOf(message.chatId);
    const ownAccount = this.ownAccount();
    if (!groups || !group) return;
    if (message.fromMe && (!ownAccount || group.own.includes(message.id))) return;
    if (message.type === 'reaction' || message.type === 'system') return;
    if (isAvaAnswer(message.body ?? '')) return;
    if (!this.isNew(millisOf(message.at))) return;
    const text = message.type === 'chat' ? message.body : '';
    const asked =
      message.type === 'chat'
        ? askedBy(
            { text, mentions: message.mentions ?? [], quotedId: message.quotedId ?? null },
            { ids: this.mine(), ownAccount, own: group.own },
          )
        : null;
    groups.take(
      group,
      {
        id: message.id,
        text,
        sender: message.participant ?? message.senderNumber ?? message.chatId,
        senderName: message.senderName,
        quotedId: message.type === 'chat' ? (message.quotedId ?? null) : null,
        fromOwner: message.fromMe,
      },
      asked,
    );
  }

  private groupsFetch: Promise<void> | null = null;
  private groupsFailedAt = 0;

  private groupBook(): GroupBook {
    if (!this.groups) fail('unavailable', 'WhatsApp is still starting.');
    return this.groups;
  }

  /** The groups Ava's number is in, fresh from WhatsApp when it is linked; one turned on or off. */
  async groupList(request: WhatsAppGroupsRequest): Promise<WhatsAppGroup[]> {
    const groups = this.groupBook();
    if (request.action === 'list') {
      const driver = this.driver;
      // One fetch at a time, and a failed one waits a minute: the app's settings page reads every few seconds, and
      // asking WhatsApp for the groups that often risks Ava's number
      const due = this.now() - this.groupsFailedAt >= GROUPS_RETRY_MS;
      if (driver?.groups && this.state === 'linked' && !groups.fresh() && due) {
        const fetchGroups = driver.groups.bind(driver);
        this.groupsFetch ??= (async () => {
          try {
            const hints = this.deps.workspaces?.() ?? [];
            groups.sync(await fetchGroups(), name => guessWorkspace(name, hints));
          } catch (error) {
            this.groupsFailedAt = this.now();
            this.deps.log.warn('WhatsApp groups could not be listed', { error: (error as Error).name });
          } finally {
            this.groupsFetch = null;
          }
        })();
        await this.groupsFetch;
      }
      return groups.list();
    }
    if (!request.groupId) fail('invalid', 'Say which group.');
    switch (request.action) {
      case 'mode':
        if (!request.mode) fail('invalid', 'Say quiet or answer.');
        return groups.setMode(request.groupId, request.mode);
      case 'workspace': {
        const workspaceId = request.workspaceId ?? null;
        const known = this.deps.workspaces?.() ?? [];
        if (workspaceId !== null && !known.some(workspace => workspace.id === workspaceId)) {
          fail('not_found', 'There is no workspace with that id. Open your browser so Ava Brain sees your workspaces.');
        }
        return groups.setWorkspace(request.groupId, workspaceId);
      }
      case 'limits':
        return groups.setLimits(request.groupId, request);
      default:
        return groups.set(request.groupId, request.action === 'on');
    }
  }

  /** The groups a name he said may mean, best first, fresh from WhatsApp when it is linked. */
  async groupFind(query: string): Promise<WhatsAppGroup[]> {
    await this.groupList({ action: 'list' });
    return this.groupBook().find(query);
  }

  /**
   * Joining, leaving and running a group (#20). Reached only from his click in the WhatsApp settings: no agent
   * action calls it. Members get ids of Ava Brain's own, good until it restarts.
   */
  async groupAdmin(
    request: Omit<WhatsAppGroupAdminRequest, 'requestId'>,
  ): Promise<{ groups: WhatsAppGroup[]; members?: WhatsAppGroupMember[] }> {
    const groups = this.groupBook();
    const driver = this.driver;
    if (!driver || this.state !== 'linked') fail('unavailable', 'WhatsApp is not linked on your Mac.');
    if (!this.saved.ownerNumber) {
      fail('invalid', 'Ava needs a WhatsApp number of her own for groups: on your own account she would act as you.');
    }
    const relist = async () => {
      groups.stale();
      return this.groupList({ action: 'list' });
    };
    if (request.action === 'join') {
      const code = inviteCodeOf(request.invite ?? '');
      if (!code) fail('invalid', 'Paste the group’s invite link (chat.whatsapp.com/…).');
      if (!driver.joinGroup) fail('unavailable', 'This WhatsApp client cannot join groups.');
      await driver.joinGroup(code);
      return { groups: await relist() };
    }
    if (!request.groupId) fail('invalid', 'Say which group.');
    const chatId = groups.chatOfAny(request.groupId);
    switch (request.action) {
      case 'leave':
        if (!driver.leaveGroup) fail('unavailable', 'This WhatsApp client cannot leave groups.');
        await driver.leaveGroup(chatId);
        groups.forget(chatId);
        return { groups: await relist() };
      case 'rename': {
        const name = (request.text ?? '').trim();
        if (!name || name.length > 100) fail('invalid', 'A group name is 1 to 100 characters.');
        if (!driver.renameGroup) fail('unavailable', 'This WhatsApp client cannot rename groups.');
        await driver.renameGroup(chatId, name);
        return { groups: await relist() };
      }
      case 'describe':
        if (!driver.describeGroup) fail('unavailable', 'This WhatsApp client cannot change descriptions.');
        await driver.describeGroup(chatId, (request.text ?? '').trim());
        return { groups: groups.list() };
      case 'remove':
      case 'promote':
      case 'demote': {
        const found = (request.memberIds ?? []).map(id => this.memberIds.get(`${request.groupId}:${id}`));
        if (!found.length || found.some(member => !member)) {
          fail('not_found', 'Look at the members again: that list is old.');
        }
        const members = found as { id: string; phone: string | null }[];
        if (members.some(member => this.isAvaOrOwner(member))) {
          fail('invalid', 'Ava does not change her own place in a group, or yours.');
        }
        if (!driver.changeMembers) fail('unavailable', 'This WhatsApp client cannot change members.');
        await driver.changeMembers(
          chatId,
          members.map(member => member.id),
          request.action,
        );
        return { groups: groups.list(), members: await this.membersOf(request.groupId, chatId) };
      }
      default:
        return { groups: groups.list(), members: await this.membersOf(request.groupId, chatId) };
    }
  }

  // "<groupId>:m_…" → the member's WhatsApp ids, from the last members list he looked at
  private readonly memberIds = new Map<string, { id: string; phone: string | null }>();

  /** Ava herself, or him: by either id WhatsApp gives (a @lid one, or the phone one beside it). */
  private isAvaOrOwner(member: { id: string; phone?: string | null }): boolean {
    const mine = this.mine();
    const owner = this.saved.ownerNumber;
    return [member.id, member.phone].some(
      id =>
        Boolean(id) &&
        (mine.has(id!) ||
          this.saved.ownerAliases.includes(id!) ||
          (owner !== null && (id === cUs(owner) || numberOfJid(id) === owner))),
    );
  }

  private mine(): Set<string> {
    return new Set([...this.saved.selfIds, ...(this.saved.number ? [cUs(this.saved.number)] : [])]);
  }

  private async membersOf(groupId: string, chatId: string): Promise<WhatsAppGroupMember[]> {
    const driver = this.driver;
    if (!driver?.members) fail('unavailable', 'This WhatsApp client cannot list members.');
    const mine = this.mine();
    for (const key of [...this.memberIds.keys()]) if (key.startsWith(`${groupId}:`)) this.memberIds.delete(key);
    return (await driver.members(chatId)).slice(0, 1100).map(member => {
      const id = `m_${createHash('sha256').update(`${groupId}:${member.id}:${MEMBER_SALT}`).digest('hex').slice(0, 16)}`;
      this.memberIds.set(`${groupId}:${id}`, { id: member.id, phone: member.phone ?? null });
      const number = numberOfJid(member.id) ?? numberOfJid(member.phone);
      const ava = mine.has(member.id) || Boolean(member.phone && mine.has(member.phone));
      return {
        id,
        label: number ? `+${number}` : `Member …${id.slice(-4)}`,
        admin: member.admin,
        ava,
        owner: !ava && this.isAvaOrOwner(member),
      };
    });
  }

  groupPull(): WhatsAppGroupMessage[] {
    return this.groups?.pull() ?? [];
  }

  groupAck(ids: string[]): void {
    this.groups?.ack(ids);
  }

  /** Ava's answer in a group: words only, to a group he turned on, within its limits (never his hour). */
  async groupReply(request: Omit<WhatsAppGroupReplyRequest, 'requestId'>): Promise<WhatsAppStatus> {
    const groups = this.groupBook();
    const driver = this.driver;
    if (!driver || this.state !== 'linked') fail('unavailable', 'WhatsApp is not linked on your Mac.');
    const body = bodyOf(request.text);
    if (!body) fail('invalid', 'There is nothing to send.');
    const chatId = groups.replyChat(request.groupId, request.replyTo);
    let id: string | null;
    try {
      const said = this.ownAccount() ? `${GROUP_ANSWER_PREFIX}${body}` : body;
      id = await driver.sendText(chatId, `${said}${OWN_MARK}`, {});
    } catch (error) {
      groups.release(request.groupId);
      this.deps.log.warn('WhatsApp group send failed', { error: (error as Error).name });
      throw error;
    }
    groups.sent(request.groupId, id);
    return this.status();
  }

  /**
   * Words to a guest's chat, never his: linked, never quoting, and counted by the guests' own limits (see
   * ./guests.ts), never his. Nothing of it is kept here: a send to a guest is not "hers" for his "delete that",
   * and its words are never remembered, so nothing he types himself is ever taken for it. Her copy coming back
   * in that chat is hers (fromMe) and dropped.
   */
  private async sendToGuest(chatId: string, text: string): Promise<void> {
    if (this.isOwnerChat(chatId)) fail('forbidden', 'That chat is yours, not a guest’s.');
    const driver = this.driver;
    if (!driver || this.state !== 'linked') fail('unavailable', 'WhatsApp is not linked on your Mac.');
    const body = bodyOf(text);
    if (!body) fail('invalid', 'There is nothing to send.');
    try {
      await driver.sendText(chatId, `${body}${OWN_MARK}`, {});
    } catch (error) {
      this.deps.log.warn('WhatsApp guest send failed', { error: (error as Error).name });
      throw error;
    }
  }

  private guestBook(): Guests {
    if (!this.guests) fail('unavailable', 'WhatsApp is still starting.');
    return this.guests;
  }

  guestList(request: WhatsAppGuestsRequest): WhatsAppGuest[] {
    const guests = this.guestBook();
    if (request.action === 'list') return guests.list();
    if (!request.guestId) fail('invalid', 'Say which guest.');
    return guests.manage(request.action, request.guestId);
  }

  joinCodes(request: WhatsAppJoinCodesRequest): WhatsAppJoinCode[] {
    const guests = this.guestBook();
    if (request.action === 'create') return guests.createCode(request);
    if (request.action === 'revoke') {
      if (!request.code) fail('invalid', 'Say which code.');
      return guests.revokeCode(request.code);
    }
    return guests.codes();
  }

  guestPull(): WhatsAppGuestMessage[] {
    return this.guests?.pull() ?? [];
  }

  guestAck(ids: string[]): void {
    this.guests?.ack(ids);
  }

  /** Ava's answer to a guest: words only, to that guest's chat only, within their hourly cap. */
  async guestReply(request: Omit<WhatsAppGuestReplyRequest, 'requestId'>): Promise<WhatsAppStatus> {
    const guests = this.guestBook();
    const chatId = guests.replyChat(request.guestId);
    await this.sendToGuest(chatId, request.text);
    guests.sent(request.guestId);
    return this.status();
  }

  private outreachBook(): Outreach {
    if (!this.outreach) fail('unavailable', 'WhatsApp is still starting.');
    return this.outreach;
  }

  /**
   * Finding someone in his phonebook, and a message to them (#206). A send comes only after the extension's gate
   * (his click, or a rule he made for that person): here it is held to who asked to stop, and to both hourly limits.
   */
  async outreachRequest(request: Omit<WhatsAppOutreachRequest, 'requestId'>): Promise<WhatsAppContact[]> {
    const book = this.outreachBook();
    if (request.action === 'find') return book.find(request.query ?? '');
    const { number, text } = request;
    if (!number || !text) fail('invalid', 'Say who to write to, and what.');
    const chatId = cUs(number);
    const driver = this.outreachCheck(number);
    const body = bodyOf(text);
    if (!body) fail('invalid', 'There is nothing to send.');
    // Kind null: not one of her messages to him, so "change that" or "delete that" can never reach it
    await this.deliver(chatId, null, () => driver.sendText(chatId, `${body}${OWN_MARK}`, {}));
    return [book.sent(number, request.name ?? `+${number}`)];
  }

  /** Whether a message to `number` may go now (not his or Ava's number, not stopped, under both limits); the driver. */
  outreachCheck(number: string, spare = 0): WaDriver {
    const book = this.outreachBook();
    if (this.isOwnerChat(cUs(number)) || number === this.saved.ownerNumber || number === this.saved.number) {
      fail('invalid', 'That number is yours or Ava’s: there is no one else to write to.');
    }
    book.check(number);
    const driver = this.driver;
    if (!driver || this.state !== 'linked') fail('unavailable', 'WhatsApp is not linked on your Mac.');
    const recent = this.recentSends();
    // `spare`: messages that go first (an ask and his "Allowed" reply), so the send itself still fits after his YES
    if (recent.length + spare >= this.limit) {
      fail(
        'rate_limit',
        `Ava has sent ${recent.length} of ${this.limit} WhatsApp messages this hour; try again later.`,
        {
          retryAfterMs: recent[0] !== undefined ? recent[0] + HOUR_MS - this.now() : HOUR_MS,
        },
      );
    }
    return driver;
  }

  outreachPull(): WhatsAppOutreachMessage[] {
    return this.outreach?.pull() ?? [];
  }

  outreachAck(ids: string[]): void {
    this.outreach?.ack(ids);
  }

  /**
   * His reaction on a message in his chat, or its removal, for the extension: the message's id and the emoji only.
   * Her own reactions coming back in the self chat, history, and repeats are not his.
   */
  private takeReaction(message: WaIncoming, chatId: string): void {
    const reaction = message.reaction;
    if (!reaction?.targetId || !message.id) return;
    const since = this.now() - REACTION_ECHO_MS;
    const echo = `react:${reaction.targetId}:${reaction.emoji}`;
    if (message.fromMe && this.saved.echoes.some(item => item.key === echo && item.at > since)) return;
    if (!this.isNew(millisOf(message.at))) return;
    if (this.saved.seen.includes(message.id)) return;
    this.saved.seen = [...this.saved.seen, message.id].slice(-SEEN_MAX);
    this.saved.lastInAt = this.now();
    const item: QueuedReaction = {
      id: message.id.slice(0, 200),
      targetId: reaction.targetId.slice(0, 200),
      emoji: reaction.emoji.slice(0, 32),
      at: this.now(),
      chatId,
    };
    this.saved.reactions = [...this.saved.reactions, item].slice(-QUEUE_MAX);
    this.save();
  }

  /**
   * What goes in the queue for an owner's message: his words (a link marked as one), or a voice note, picture or
   * document with its caption, its file fetched and capped. Anything else gets a plain answer here, and null.
   */
  private async itemOf(message: WaIncoming, chatId: string): Promise<Queued | null> {
    const text = message.body.trim().slice(0, WHATSAPP_TEXT_MAX);
    const base = { id: message.id, text, at: writtenAt(message.at, this.now()), chatId, media: null, link: null };
    const quotedId = message.quotedId ?? null;
    if (message.type === 'chat') {
      if (!text) return null;
      const link = message.link ? cleanLink(message.link) : linkInText(text);
      return { ...base, kind: link ? 'link' : 'text', link, quotedId };
    }
    const reply = async (words: string) => {
      await this.sendTo(chatId, words).catch(() => {});
      return null;
    };
    const kind = MEDIA_KINDS[message.type];
    if (!kind) return reply(NOT_YET_TEXT[message.type] ?? TEXT_ONLY_TEXT);
    const info = message.media;
    const cap = WHATSAPP_MEDIA_MAX_BYTES[kind];
    if (info?.size && info.size > cap) return reply(tooBigText(kind, info.size));
    if (!message.download) return reply(DOWNLOAD_FAILED_TEXT);
    let bytes: Buffer;
    try {
      bytes = await message.download(cap);
    } catch (error) {
      // The reason's kind only: never the file, its name or the chat
      this.deps.log.warn('A WhatsApp file could not be downloaded', { kind, error: (error as Error).name });
      return reply(DOWNLOAD_FAILED_TEXT);
    }
    if (bytes.length > cap) return reply(tooBigText(kind, bytes.length));
    if (!bytes.length) return reply(DOWNLOAD_FAILED_TEXT);
    const media = {
      mediaType: info?.mediaType ?? 'application/octet-stream',
      size: bytes.length,
      name: info?.name ?? null,
      seconds: info?.seconds ?? null,
      voiceNote: info?.voiceNote ?? false,
    };
    if (kind === 'document') {
      return { ...base, kind, media, quotedId, savedAs: this.keepDocument(bytes, media.name, media.mediaType) };
    }
    privateDir(this.mediaDir);
    writeFileSync(this.mediaFile(message.id), bytes, { mode: 0o600 });
    return { ...base, kind, media, quotedId };
  }

  /** Keeps a document he sent in whatsapp/files, under a safe name of its own, and returns where. */
  private keepDocument(bytes: Buffer, name: string | null, mediaType: string): string {
    privateDir(this.filesDir);
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const fallback = `document${extensionOf(mediaType)}`;
    const safe =
      (name ?? fallback)
        .replace(/[/\\:\u0000-\u001f]/g, '_')
        .replace(/^\.+/, '')
        .slice(-120) || fallback;
    let path = join(this.filesDir, `${day} ${safe}`);
    for (let n = 2; existsSync(path); n++) path = join(this.filesDir, `${day} (${n}) ${safe}`);
    writeFileSync(path, bytes, { mode: 0o600 });
    this.pruneFiles();
    return path;
  }

  /** Keeps the kept documents under FILES_MAX_BYTES in all, letting the oldest go. */
  private pruneFiles(): void {
    const files = readdirSync(this.filesDir)
      .map(name => {
        const path = join(this.filesDir, name);
        const stat = statSync(path);
        return { path, size: stat.size, at: stat.mtimeMs };
      })
      .sort((a, b) => b.at - a.at);
    let total = 0;
    for (const file of files) {
      total += file.size;
      // The newest always stays
      if (total > FILES_MAX_BYTES && file !== files[0]) rmSync(file.path, { force: true });
    }
  }

  private mediaFile(id: string): string {
    return join(this.mediaDir, `${createHash('sha256').update(id).digest('hex').slice(0, 32)}.bin`);
  }

  /** Removes the files that waited beside these queued messages. */
  private dropMedia(items: Queued[]): void {
    for (const item of items) {
      if (item.media && item.kind !== 'document') rmSync(this.mediaFile(item.id), { force: true });
    }
  }

  /** The owner chat a message is in, or null when it is anyone else's (and must be dropped). */
  private ownerChatFor(message: WaIncoming): string | null {
    if (message.isGroup || /@(g\.us|broadcast|newsletter)$/.test(message.chatId)) return null;
    if (this.isSelfChat(message.chatId)) return message.fromMe ? message.chatId : null;
    // In the owner's chat, only what the owner wrote; what Ava sent there is her own
    if (message.fromMe) return null;
    if (this.saved.ownerAliases.includes(message.chatId)) return message.chatId;
    const owner = this.saved.ownerNumber;
    if (!owner) return null;
    if (message.chatId === cUs(owner) || numberOfJid(message.chatId) === owner) return message.chatId;
    // A chat in @lid form is the owner's only when the message shows his number
    if (message.chatId.endsWith('@lid') && message.senderNumber === owner) {
      this.guests?.forgetChat(message.chatId);
      this.saved.ownerAliases = [...this.saved.ownerAliases, message.chatId].slice(-5);
      return message.chatId;
    }
    return null;
  }

  private isSelfChat(chatId: string): boolean {
    return Boolean(this.saved.number) && (this.saved.selfIds.includes(chatId) || chatId === cUs(this.saved.number!));
  }

  private isOwnerChat(chatId: string): boolean {
    if (this.isSelfChat(chatId) || this.saved.ownerAliases.includes(chatId)) return true;
    const owner = this.saved.ownerNumber;
    return Boolean(owner) && chatId === cUs(owner!);
  }

  /** Keeps a chat of his that Ava heard from, newest last. */
  private learnChat(chatId: string): void {
    this.guests?.forgetChat(chatId);
    this.saved.ownerAliases = [...this.saved.ownerAliases.filter(id => id !== chatId), chatId].slice(-5);
  }

  /**
   * His connect code, sent from his phone: that chat becomes his, and Ava says so there. The message must be the
   * code and nothing else (no list of guesses), typed rather than forwarded, from his number when WhatsApp shows
   * one; a few wrong code-like messages and the code is gone, so it cannot be guessed. Sent in his own "Message
   * yourself" chat, the code is used up there (that chat is his already) and never becomes a task.
   */
  private async connectFrom(message: WaIncoming): Promise<boolean> {
    const code = this.pendingCode();
    if (!code || message.isGroup || message.type !== 'chat') return false;
    if (this.isSelfChat(message.chatId)) {
      if (!message.fromMe || message.body.trim().toUpperCase() !== code) return false;
      const at = millisOf(message.at);
      if (!this.isNew(at)) return false;
      this.saved.connectCode = null;
      this.saved.lastInAt = this.now();
      this.saved.seen = [...this.saved.seen, message.id].slice(-SEEN_MAX);
      this.save();
      await this.sendTo(message.chatId, 'This chat is already yours.').catch(() => {});
      return true;
    }
    if (message.fromMe || /@(g\.us|broadcast|newsletter)$/.test(message.chatId)) return false;
    if (!CODE_LIKE.test(message.body)) return false;
    const owner = this.saved.ownerNumber;
    const wrongSender = Boolean(owner && message.senderNumber && message.senderNumber !== owner);
    if (message.body.trim().toUpperCase() !== code || message.forwarded || wrongSender) {
      const pending = this.saved.connectCode!;
      pending.misses = (pending.misses ?? 0) + 1;
      if (pending.misses >= CONNECT_MAX_MISSES) {
        this.saved.connectCode = null;
        this.deps.log.warn('WhatsApp connect code thrown away after wrong tries');
      }
      this.save();
      return true;
    }
    // A code in synced history is not him sending it now
    const at = millisOf(message.at);
    if (!this.isNew(at)) return false;
    this.saved.connectCode = null;
    this.saved.needsFirstMessage = false;
    this.saved.lastInAt = this.now();
    this.saved.seen = [...this.saved.seen, message.id].slice(-SEEN_MAX);
    this.learnChat(message.chatId);
    this.save();
    this.deps.log.info('WhatsApp phone connected');
    await this.sendTo(message.chatId, CONNECTED_TEXT).catch(() => {});
    return true;
  }

  /** Said since this session was ready (or while its line was down), and not so long ago it is stale. */
  private isNew(at: number): boolean {
    return (
      this.readyAt !== null && at > 0 && at >= this.readyAt - HISTORY_GRACE_MS && at >= this.now() - OFFLINE_MAX_MS
    );
  }

  /** One of Ava's own sends coming back in the self chat: her mark, her id, or her words. */
  private isEcho(message: WaIncoming): boolean {
    if (!message.fromMe) return false;
    if (message.body.includes(OWN_MARK)) return true;
    const since = this.now() - ECHO_MS;
    const keys = new Set(this.saved.echoes.filter(item => item.at > since).map(item => item.key));
    return keys.has(`id:${message.id}`) || keys.has(`text:${hashOf(message.body)}`);
  }

  private remember(key: string): void {
    const since = this.now() - ECHO_MS;
    this.saved.echoes = [
      ...this.saved.echoes.filter(item => item.at > since && item.key !== key),
      { key, at: this.now() },
    ].slice(-ECHOES_MAX);
  }

  // ── Bookkeeping ──

  /** The chat an answer goes to; outside quiet hours, anything goes, in them only answers and approvals. */
  private answerChat(request: { kind: WhatsAppNoticeKind; replyTo?: string }): string {
    if (
      !ALWAYS_SENT.has(request.kind) &&
      inQuietHours(new Date(this.now()), this.saved.quietStart, this.saved.quietEnd)
    ) {
      fail('forbidden', 'It is quiet hours: only answers and approvals go out now.');
    }
    const chatId = (request.replyTo && this.chatOf(request.replyTo)) || this.defaultChat();
    if (!chatId) fail('unavailable', 'WhatsApp is not linked on your Mac.');
    return chatId;
  }

  /** His message to show quoted above an answer, when asked and its words are still in memory. */
  private quoteOf(request: { replyTo?: string; quote?: boolean }, chatId: string): WaQuote | undefined {
    if (!request.quote || !request.replyTo) return undefined;
    const quoted = this.quotable.get(request.replyTo);
    if (!quoted || this.chatOf(request.replyTo) !== chatId) return undefined;
    // In the self chat his messages are the account's own
    return { chatId, id: request.replyTo, fromMe: this.isSelfChat(chatId), ...quoted };
  }

  /** A message to react to: one of hers or his by id, or her own last one. */
  private refOf(messageId: string | undefined): WaRef | null {
    if (!messageId) {
      const last = this.saved.own.at(-1);
      return last ? { chatId: last.chatId, id: last.id, fromMe: true } : null;
    }
    const own = this.saved.own.find(item => item.id === messageId);
    if (own) return { chatId: own.chatId, id: own.id, fromMe: true };
    const chatId = this.chatOf(messageId);
    return chatId ? { chatId, id: messageId, fromMe: this.isSelfChat(chatId) } : null;
  }

  private defaultChat(): string | null {
    // A chat he wrote from exists for sure; his number's own id may not yet
    const known = this.saved.ownerAliases.at(-1);
    if (known) return known;
    if (this.saved.ownerNumber) return cUs(this.saved.ownerNumber);
    return this.saved.number ? cUs(this.saved.number) : null;
  }

  private chatOf(messageId: string): string | null {
    return (
      this.saved.queue.find(item => item.id === messageId)?.chatId ??
      this.saved.chats.find(item => item.id === messageId)?.chatId ??
      null
    );
  }

  private recentSends(): number[] {
    const since = this.now() - HOUR_MS;
    return this.saved.sentAt.filter(at => at > since);
  }

  private dropExpired(): void {
    const since = this.now() - QUEUE_TTL_MS;
    if (this.saved.reactions.some(item => item.at <= since)) {
      this.saved.reactions = this.saved.reactions.filter(item => item.at > since);
      this.save();
    }
    const kept = this.saved.queue.filter(item => item.at > since);
    if (kept.length !== this.saved.queue.length) {
      this.dropMedia(this.saved.queue.filter(item => item.at <= since));
      this.saved.queue = kept;
      this.save();
    }
  }

  private setState(state: WhatsAppState, message: string | null): void {
    if (state !== this.state) this.deps.log.info('WhatsApp', { state });
    if (state !== 'linked') this.reconnect = null;
    this.state = state;
    this.message = message;
  }

  private save(): void {
    privateDir(this.dir);
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(this.saved), { mode: 0o600 });
    renameSync(temp, this.file);
  }
}

/** A link's address made safe to keep: http(s) only, its preview's words trimmed. */
function cleanLink(link: WhatsAppLink): WhatsAppLink | null {
  const url = /^https?:\/\//i.test(link.url) ? link.url : `https://${link.url}`;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  } catch {
    return null;
  }
  return {
    url: url.slice(0, 2000),
    title: link.title?.trim().slice(0, 300) || null,
    description: link.description?.trim().slice(0, 1000) || null,
  };
}

/** The first web address in his words, when WhatsApp sent no preview of it. */
export function linkInText(text: string): WhatsAppLink | null {
  const match = URL_IN_TEXT.exec(text)?.[0].replace(/[.,;:!?)\]]+$/, '');
  return match ? cleanLink({ url: match, title: null, description: null }) : null;
}

const EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
};
const extensionOf = (mediaType: string) => EXTENSIONS[mediaType.split(';')[0].trim()] ?? '';

/** Words to send: her mark taken out (it goes on the end), trimmed, short enough for WhatsApp. */
function bodyOf(text: string): string {
  return text
    .replaceAll(OWN_MARK, '')
    .trim()
    .slice(0, WHATSAPP_TEXT_MAX - OWN_MARK.length);
}

/** An Ogg stream whose first page holds an Opus header: what WhatsApp plays as a voice note. */
export function isOggOpus(bytes: Buffer): boolean {
  return bytes.subarray(0, 4).toString('latin1') === 'OggS' && bytes.subarray(0, 80).includes('OpusHead');
}

/** An error's code and words, whatever shape the driver threw it in. */
function errorText(error: unknown): string {
  if (error instanceof Error) return `${(error as { code?: unknown }).code ?? ''} ${error.message}`;
  return typeof error === 'string' ? error : JSON.stringify(error ?? '');
}
