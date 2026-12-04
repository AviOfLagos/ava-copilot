import { nameKey } from '../text';
import type { MessageKind, SeenHandle, Settings } from '../types';
import { TwinError } from '../types';
import { decodeText } from './input';
import type { Emit, ImportInput, Importer } from './input';
import { isFacebookExport, repairText } from './instagram';

/**
 * Messenger, in the two shapes Facebook hands it over. "Download your information" (JSON) keeps each chat as
 * `messages/inbox/<chat>/message_1.json`, the same shape as Instagram's. Chats that are end-to-end encrypted are not
 * in it: those come from Messenger's own "Download secure storage data", one JSON file a chat, with other field
 * names. Both are read here. Neither says which participant is the user, so that is read from the profile file
 * when the export has one, or from the one name that is in every chat.
 */

const THREAD =
  /(?:^|\/)messages\/(?:inbox|archived_threads|filtered_threads|message_requests|e2ee_cutover)\/([^/]+)\/message_(\d+)\.json$/;
const PROFILE = /(?:^|\/)profile_information\/profile_information\.json$/;
// Secure storage: "<chat name>_<number>.json", at the top or under messages/
const SECURE = /^(?:messages\/)?[^/]+_\d+\.json$/;
const AUTO =
  /^(?:.{1,60} (?:liked|reacted .{1,12} to) (?:a|your) message ?|you sent an attachment\.|.{1,60} sent an attachment\.|.{1,60} (?:started|missed|joined) (?:a|an|the|your) (?:video |audio )?(?:chat|call)\.?|you (?:started|missed|joined) (?:a|an|the) (?:video |audio )?(?:chat|call)\.?|.{1,60} (?:named|left|created) the group.*|.{1,60} added .{1,60} to the group\.|.{1,60} set (?:the|your|his|her|their) (?:nickname|emoji|quick reaction).*|.{1,60} changed the (?:chat theme|group photo).*|.{1,60} unsent a message|you missed a (?:video |audio )?call from .{1,60}|.{1,60} missed your (?:video |audio )?call\.?|the (?:video |audio )?(?:chat|call) ended\.?)$/i;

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

const kindOf = (text: string, media: boolean): MessageKind =>
  !text ? (media ? 'media' : 'system') : AUTO.test(text) ? 'system' : 'text';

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
    const at = Number(message?.timestamp_ms);
    if (!message || !sender || !Number.isFinite(at)) continue;
    const text = fixed(message.content).trim();
    const media = ['photos', 'videos', 'audio_files', 'files', 'gifs', 'sticker', 'share'].some(
      field => field in message,
    );
    // A link passed on with nothing said is not the user's words
    const shared = media && 'share' in message && /^https?:\/\/\S+$/.test(text);
    // A call is a line Facebook wrote, whatever its words
    const kind =
      'call_duration' in message ? 'system' : shared || message.is_unsent === true ? 'media' : kindOf(text, media);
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
    const at = Number(message.timestamp);
    if (!sender || !Number.isFinite(at)) continue;
    const text = asText(message.text).trim();
    const media = asArray(message.media).length > 0;
    const type = asText(message.type).toLowerCase();
    const said = !type || type === 'text';
    lines.push({
      sender,
      at,
      text: message.isUnsent === true ? '' : text,
      kind: message.isUnsent === true ? 'system' : said ? kindOf(text, media) : text ? 'media' : 'system',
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
    const threads = input.files.some(file => THREAD.test(file));
    if (threads) return isFacebookExport(input) ? 0.97 : 0;
    const secure = input.files.filter(file => SECURE.test(file)).sort();
    if (!secure.length) return 0;
    // One read settles it: a secure-storage chat names its messages' senders its own way
    const first = asRecord(parseJson(await input.read(secure[0]).catch(() => Buffer.alloc(0))));
    return first && secureThread('', first) ? 0.85 : 0;
  },

  async read(input: ImportInput, emit: Emit, settings: Settings) {
    const threads = new Map<string, Thread>();
    const add = (thread: Thread | null) => {
      if (!thread) return;
      const known = threads.get(thread.key);
      if (known) known.lines.push(...thread.lines);
      else threads.set(thread.key, thread);
    };
    for (const file of input.files.filter(name => THREAD.test(name)).sort()) {
      add(facebookThread(THREAD.exec(file)![1], parseJson(await input.read(file))));
    }
    if (!threads.size) {
      for (const file of input.files.filter(name => SECURE.test(name)).sort()) {
        add(secureThread(file.replace(/^messages\//, '').replace(/\.json$/, ''), parseJson(await input.read(file))));
      }
    }
    const all = [...threads.values()];
    if (!all.length) throw new TwinError('unreadable', 'No Messenger chats were found in that export.');

    // Who the export belongs to: its profile file says, else the one name that is in every chat
    let owner = '';
    const profileFile = input.files.find(file => PROFILE.test(file));
    if (profileFile) {
      const profile = asRecord(asRecord(parseJson(await input.read(profileFile)))?.profile_v2);
      owner = repairText(asText(asRecord(profile?.name)?.full_name)).trim();
    }
    const myKeys = new Set(settings.myNames.map(nameKey));
    if (owner) myKeys.add(nameKey(owner));
    const present = () => all.some(thread => thread.participants.some(name => myKeys.has(nameKey(name))));
    if (all.length >= 2 && !present()) {
      const seenIn = new Map<string, number>();
      for (const thread of all) {
        for (const name of new Set(thread.participants)) seenIn.set(name, (seenIn.get(name) ?? 0) + 1);
      }
      const everywhere = [...seenIn].filter(([, count]) => count === all.length).map(([name]) => name);
      if (everywhere.length === 1) {
        owner = everywhere[0];
        myKeys.add(nameKey(owner));
      }
    }
    if (!present()) {
      throw new TwinError(
        'needs_name',
        'Ava could not tell which side of these chats is you. Add your name as Messenger shows it, then import again.',
      );
    }
    if (owner) emit.me(owner);
    const isMe = (name: string) => myKeys.has(nameKey(name));

    let kept = 0;
    for (const thread of all) {
      // A chat the user is not named in cannot be split into sides
      if (!thread.participants.some(isMe)) continue;
      const others = thread.participants.filter(name => !isMe(name));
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
        const mine = isMe(line.sender);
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
