import type { MessageKind, SeenHandle, Settings } from '../types';
import { TwinError } from '../types';
import { decodeText } from './input';
import type { Emit, ImportInput, Importer } from './input';
import { facebookFile, repairText } from './instagram';
import { exportOwner, ownerOrThrow, splits } from './owner';

/**
 * Messenger, in the two shapes Facebook hands it over. "Download your information" (JSON) keeps each chat as
 * `messages/inbox/<chat>/message_1.json`, the same shape as Instagram's. Chats that are end-to-end encrypted are not
 * in it: those come from Messenger's own "Download secure storage data", one JSON file a chat, with other field
 * names. Both are read here. Neither says which participant is the user, so that is read from the profile file
 * when the export has one, or from the one name that is in every chat.
 */

const THREAD =
  /(?:^|\/)messages\/(?:inbox|archived_threads|filtered_threads|message_requests|e2ee_cutover)\/([^/]+)\/message_\d+\.json$/;
const PROFILE = /(?:^|\/)profile_information\/profile_information\.json$/;
// Secure storage: "<chat name>_<number>.json", at the top or under messages/
const SECURE = /^(?:messages\/)?[^/]+_\d+\.json$/;
// Lines Facebook writes itself in a person's name. They start with that person (or "You") and are nothing but the
// line: "sorry i missed your call" and "I left the group because…" are people talking
const ACT =
  /^(?:liked a message|reacted .{1,12} to (?:a|your) message|sent an attachment\.|sent a (?:link|photo|video|gif|sticker|voice message)\.?|(?:started|missed|joined) (?:a|an|the|your) (?:video |audio )?(?:chat|call)\.?|missed (?:a|your) (?:video |audio )?call(?: from .{1,60})?\.?|called(?: you)?\.?|named the group .{1,200}|left the group\.|created the group\.|added .{1,60} to the group\.|removed .{1,60} from the group\.|set (?:the|your|his|her|their|[^ ]{1,40}) (?:nickname|emoji|quick reaction).{0,200}|changed the (?:chat theme|group photo).{0,200}|unsent a message\.?)$/i;
const ALONE =
  /^(?:you are now connected on messenger\.?|liked a message|the (?:video |audio )?(?:chat|call) ended\.?)$/i;

/** Whether a line is one Facebook wrote: "<a participant> left the group.", "You sent an attachment." */
export function automatic(text: string, subjects: readonly string[]): boolean {
  const line = text.trim();
  if (ALONE.test(line)) return true;
  const lower = line.toLowerCase();
  // Facebook may write the line with the first name alone
  const firsts = subjects.map(subject => subject.trim().split(/\s+/)[0] ?? '');
  return ['You', ...subjects, ...firsts].some(subject => {
    const start = `${subject.toLowerCase()} `;
    return Boolean(subject) && lower.startsWith(start) && ACT.test(line.slice(start.length));
  });
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

function parseJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(decodeText(bytes));
  } catch {
    return null;
  }
}

interface Line {
  sender: string;
  at: number;
  text: string;
  kind: MessageKind;
}
interface Thread {
  key: string;
  title: string;
  participants: string[];
  lines: Line[];
}

const kindOf = (text: string, media: boolean, subjects: readonly string[]): MessageKind =>
  !text ? (media ? 'media' : 'system') : automatic(text, subjects) ? 'system' : 'text';
// A stamp in seconds where milliseconds are meant would put a chat in 1970
const millis = (stamp: number) => (stamp > 0 && stamp < 1e11 ? stamp * 1000 : stamp);

/** One chat file of "Download your information": Meta spells non-ASCII text as bytes, which is undone. */
export function facebookThread(key: string, json: unknown): Thread | null {
  const record = asRecord(json);
  if (!record || !Array.isArray(record.messages) || !Array.isArray(record.participants)) return null;
  const fixed = (value: unknown) => repairText(asText(value));
  const participants = record.participants.map(each => fixed(asRecord(each)?.name).trim()).filter(Boolean);
  const lines: Line[] = [];
  for (const raw of record.messages) {
    const message = asRecord(raw);
    const sender = fixed(message?.sender_name).trim();
    const at = millis(Number(message?.timestamp_ms));
    if (!message || !sender || !Number.isFinite(at)) continue;
    const text = fixed(message.content).trim();
    const media = ['photos', 'videos', 'audio_files', 'files', 'gifs', 'sticker', 'share'].some(
      field => field in message,
    );
    // A link passed on with nothing said is not the user's words
    const shared = media && 'share' in message && /^https?:\/\/\S+$/.test(text);
    // A call is a line Facebook wrote, whatever its words
    const kind =
      'call_duration' in message
        ? 'system'
        : shared || message.is_unsent === true
          ? 'media'
          : kindOf(text, media, [sender, ...participants]);
    lines.push({ sender, at, text, kind });
  }
  return { key, title: fixed(record.title).trim() || participants[0] || key, participants, lines };
}

/** One chat file of "Download secure storage data". */
export function secureThread(key: string, json: unknown): Thread | null {
  const record = asRecord(json);
  if (!record || !Array.isArray(record.messages) || !Array.isArray(record.participants)) return null;
  const participants = record.participants.map(each => asText(each).trim()).filter(Boolean);
  const lines: Line[] = [];
  let shaped = false;
  for (const raw of record.messages) {
    const message = asRecord(raw);
    if (!message || !('senderName' in message)) continue;
    shaped = true;
    const sender = asText(message.senderName).trim();
    const at = millis(Number(message.timestamp));
    if (!sender || !Number.isFinite(at)) continue;
    const text = asText(message.text).trim();
    const media = asArray(message.media).length > 0;
    const type = asText(message.type).toLowerCase();
    const said = !type || type === 'text';
    lines.push({
      sender,
      at,
      text: message.isUnsent === true ? '' : text,
      kind:
        message.isUnsent === true
          ? 'system'
          : said
            ? kindOf(text, media, [sender, ...participants])
            : text
              ? 'media'
              : 'system',
    });
  }
  if (!shaped && record.messages.length) return null;
  return { key, title: asText(record.threadName).trim() || participants[0] || key, participants, lines };
}

const nameHandle = (name: string): SeenHandle => ({ platform: 'messenger', kind: 'name', value: name, display: name });

export const messenger: Importer = {
  kind: 'messenger',
  label: 'Messenger export',

  async detect(input) {
    const mine = facebookFile(input);
    if (input.files.some(file => THREAD.test(file) && mine(file))) return 0.97;
    if (input.files.some(file => THREAD.test(file))) return 0;
    const secure = input.files.filter(file => SECURE.test(file)).sort();
    if (!secure.length) return 0;
    // One read settles it: a secure-storage chat names its people and its messages' senders its own way
    const first = secureThread('', parseJson(await input.read(secure[0]).catch(() => Buffer.alloc(0))));
    return first && first.participants.length >= 2 && first.lines.length ? 0.85 : 0;
  },

  async read(input: ImportInput, emit: Emit, settings: Settings) {
    const threads = new Map<string, Thread>();
    const add = (thread: Thread | null) => {
      if (!thread) return;
      const known = threads.get(thread.key);
      if (known) known.lines.push(...thread.lines);
      else threads.set(thread.key, thread);
    };
    const facebook = facebookFile(input);
    for (const file of input.files.filter(name => THREAD.test(name) && facebook(name)).sort()) {
      // A chat's own folder name (it ends in the chat's number) is its key wherever it is filed: archiving a chat
      // between two exports must not make a second chat of it
      add(facebookThread(THREAD.exec(file)![1], parseJson(await input.read(file))));
    }
    if (!threads.size && !input.files.some(name => THREAD.test(name))) {
      for (const file of input.files.filter(name => SECURE.test(name)).sort()) {
        add(secureThread(file.replace(/^messages\//, '').replace(/\.json$/, ''), parseJson(await input.read(file))));
      }
    }
    const all = [...threads.values()].map(thread => ({
      ...thread,
      senders: [...new Set(thread.lines.map(line => line.sender))],
    }));
    if (!all.length) throw new TwinError('unreadable', 'No Messenger chats were found in that export.');

    let stated = '';
    const profileFile = input.files.find(file => PROFILE.test(file));
    if (profileFile) {
      const profile = asRecord(asRecord(parseJson(await input.read(profileFile)))?.profile_v2);
      stated = repairText(asText(asRecord(profile?.name)?.full_name)).trim();
    }
    const owner = ownerOrThrow(
      exportOwner(all, settings.myNames, stated),
      'Messenger',
      'ask Facebook for the export again with your profile information included: it says whose export it is.',
    );
    if (owner.learned) emit.me(owner.name);

    let kept = 0;
    for (const thread of all) {
      // A chat the user is not in, or one where someone else carries their name, cannot be split into sides
      if (!splits(thread, owner)) continue;
      // Everyone who is in the chat or wrote in it: someone who left a group is still not the one person left
      const others = [...new Set([...thread.participants, ...thread.senders])].filter(name => !owner.isMe(name));
      // A closed account shows as "Facebook user": no one to link, nothing to learn a relationship from
      if (!others.length || others.every(name => /^(?:facebook|messenger) user$/i.test(name))) continue;
      const group = others.length > 1;
      emit.conversation({
        platform: 'messenger',
        key: thread.key,
        title: group ? thread.title : others[0],
        group,
        with: group ? undefined : nameHandle(others[0]),
      });
      kept += 1;
      for (const line of thread.lines.sort((a, b) => a.at - b.at)) {
        const mine = owner.isMe(line.sender);
        emit.message({
          platform: 'messenger',
          conversation: thread.key,
          mine,
          sender: mine || !group ? undefined : nameHandle(line.sender),
          at: line.at,
          text: line.text,
          kind: line.kind,
        });
      }
    }
    if (!kept) throw new TwinError('unreadable', 'No Messenger chats with a person were found in that export.');
  },
};
