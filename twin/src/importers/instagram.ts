import type { SeenHandle, Settings } from '../types';
import { TwinError } from '../types';
import { decodeText } from './input';
import type { Emit, ImportInput, Importer } from './input';
import { exportOwner, ownerOrThrow, splits } from './owner';

/**
 * Instagram's "Download your information", in JSON: the direct messages (both sides), followers, following and
 * close friends. The folder names around them have moved between versions of the export, so files are found by the
 * end of their path. Meta writes non-ASCII text as UTF-8 bytes spelled one character each; that is undone here.
 */

const THREAD = /(?:^|\/)messages\/(?:inbox|message_requests)\/([^/]+)\/message_(\d+)\.json$/;
const HTML_THREAD = /(?:^|\/)messages\/inbox\/[^/]+\/message_\d+\.html$/;
const FOLLOWERS = /(?:^|\/)followers(?:_\d+)?\.json$/;
const FOLLOWING = /(?:^|\/)following(?:_\d+)?\.json$/;
const CLOSE = /(?:^|\/)close_friends\.json$/;
const OWNER = /(?:^|\/)personal_information\.json$/;
// Facebook keeps Messenger chats under the same `messages/inbox` as Instagram does. A chat file is Facebook's when
// the folders above its `messages/` say so, or when it sits in an export that is Facebook's (named
// "facebook-<name>", or holding Facebook's profile file) and nothing above it says Instagram. A chat's own folder
// says nothing: it is named after a person
const IN_FACEBOOK = /(?:^|\/)(?:your_facebook_activity|facebook[-_][^/]*)\//i;
const IN_INSTAGRAM = /(?:^|\/)(?:your_instagram_activity|instagram[-_][^/]*)\//i;
const FACEBOOK_PROFILE = /^(.*?)(?:personal_information\/)?profile_information\/profile_information\.json$/;
// The folders above a chat file's own `messages/<section>/<chat>/<file>`: the last such `messages`, since a folder
// someone keeps exports in may itself be called that
const above = (file: string) => /^(.*)messages\/[^/]+\/[^/]+\/[^/]+$/.exec(file)?.[1] ?? file;

/** Tells Facebook's files in an export from Instagram's: Messenger chats are read by the Messenger importer. */
export function facebookFile(input: Pick<ImportInput, 'name' | 'files'>): (file: string) => boolean {
  const roots = input.files.flatMap(file => FACEBOOK_PROFILE.exec(file)?.[1] ?? []);
  if (/^facebook[-_]/i.test(input.name)) roots.push('');
  return file => {
    const folders = above(file);
    return IN_FACEBOOK.test(folders) || (!IN_INSTAGRAM.test(folders) && roots.some(root => file.startsWith(root)));
  };
}

// Lines Instagram writes itself in a person's name
const AUTO =
  /^(?:liked a message|.{1,60} liked a message|reacted .{1,12} to your message ?|.{1,60} reacted .{1,12} to your message ?|you sent an attachment\.|.{1,60} sent an attachment\.|you (?:started|missed) an? (?:video|audio) (?:chat|call)\.?|.{1,60} (?:started|missed) an? (?:video|audio) (?:chat|call)\.?|.{1,60} wasn't notified about this message because they're in quiet mode\.)$/i;

/** Meta's export text, repaired: bytes written as characters become the characters they spell. */
export function repairText(text: string): string {
  if (!/[\u0080-ÿ]/.test(text) || /[^\u0000-ÿ]/.test(text)) return text;
  const repaired = Buffer.from(text, 'latin1').toString('utf8');
  return repaired.includes('�') ? text : repaired;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown): string => (typeof value === 'string' ? repairText(value) : '');

function parseJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(decodeText(bytes));
  } catch {
    return null;
  }
}

/** Usernames in a followers, following or close-friends file, whichever of the export's shapes it has. */
export function usernamesIn(json: unknown): string[] {
  const record = asRecord(json);
  const rows = Array.isArray(json)
    ? json
    : record
      ? ((Object.values(record).find(value => Array.isArray(value)) as unknown[] | undefined) ?? [])
      : [];
  const names: string[] = [];
  for (const row of rows) {
    const item = asRecord(row);
    if (!item) continue;
    const first = asRecord(asArray(item.string_list_data)[0]);
    const fromHref = /instagram\.com\/(?:_u\/)?([A-Za-z0-9._]{1,40})\/?$/.exec(asText(first?.href));
    const username = asText(first?.value) || asText(item.title) || (fromHref ? fromHref[1] : '');
    if (username) names.push(username);
  }
  return names;
}

interface Thread {
  key: string;
  title: string;
  participants: string[];
  messages: { sender: string; at: number; text: string; kind: 'text' | 'media' | 'system' }[];
}

export function parseThread(key: string, json: unknown): Thread | null {
  const record = asRecord(json);
  if (!record) return null;
  const participants = asArray(record.participants)
    .map(person => asText(asRecord(person)?.name))
    .filter(Boolean);
  const messages: Thread['messages'] = [];
  for (const raw of asArray(record.messages)) {
    const message = asRecord(raw);
    if (!message) continue;
    const sender = asText(message.sender_name);
    const at = Number(message.timestamp_ms);
    if (!sender || !Number.isFinite(at)) continue;
    const text = asText(message.content).trim();
    const hasMedia = ['photos', 'videos', 'audio_files', 'share', 'sticker', 'gifs'].some(field => field in message);
    let kind: Thread['messages'][number]['kind'] = 'text';
    if (!text) kind = hasMedia ? 'media' : 'system';
    else if (AUTO.test(text)) kind = 'system';
    else if (hasMedia && 'share' in message && /^https?:\/\/\S+$/.test(text)) kind = 'media';
    messages.push({ sender, at, text, kind });
  }
  return { key, title: asText(record.title) || participants[0] || key, participants, messages };
}

const nameHandle = (name: string): SeenHandle => ({ platform: 'instagram', kind: 'name', value: name, display: name });

export const instagram: Importer = {
  kind: 'instagram',
  label: 'Instagram export',

  async detect(input) {
    const facebook = facebookFile(input);
    const mine = (file: string) => !facebook(file);
    if (input.files.some(file => THREAD.test(file) && mine(file))) return 0.95;
    if (input.files.some(file => HTML_THREAD.test(file) && mine(file))) return 0.6;
    return input.files.some(file => /followers_and_following\//.test(file) && FOLLOWERS.test(file)) ? 0.7 : 0;
  },

  async read(input: ImportInput, emit: Emit, settings: Settings) {
    const facebook = facebookFile(input);
    const threadFiles = input.files.filter(file => THREAD.test(file) && !facebook(file));
    if (!threadFiles.length && input.files.some(file => HTML_THREAD.test(file) && !facebook(file))) {
      throw new TwinError(
        'unreadable',
        'This Instagram export is in HTML. Ask Instagram for it again and pick JSON as the format.',
      );
    }
    // Who the export belongs to: its own file says, else `exportOwner` works it out or says it cannot
    let owner = '';
    const ownerFile = input.files.find(file => OWNER.test(file));
    if (ownerFile) {
      const profile = asRecord(asArray(asRecord(parseJson(await input.read(ownerFile)))?.profile_user)[0]);
      const fields = asRecord(profile?.string_map_data);
      owner = asText(asRecord(fields?.Name)?.value);
    }
    const threads = new Map<string, Thread>();
    for (const file of threadFiles.sort()) {
      const key = THREAD.exec(file)![1];
      const thread = parseThread(key, parseJson(await input.read(file)));
      if (!thread) continue;
      const known = threads.get(key);
      if (known) known.messages.push(...thread.messages);
      else threads.set(key, thread);
    }
    const all = [...threads.values()].map(thread => ({
      ...thread,
      senders: [...new Set(thread.messages.map(message => message.sender))],
    }));
    const found = all.length
      ? ownerOrThrow(
          exportOwner(all, settings.myNames, owner),
          'Instagram',
          'ask Instagram for the export again with your personal information included: it says whose export it is.',
        )
      : null;
    if (found?.learned) emit.me(found.name);
    const isMe = (name: string) => Boolean(found?.isMe(name));

    for (const thread of all) {
      // A chat the user is not in, or one where someone else carries their name, cannot be split into sides
      if (!found || !splits(thread, found)) continue;
      const others = [...new Set([...thread.participants, ...thread.senders])].filter(name => !isMe(name));
      // A closed account shows as "Instagram User": no one to link, nothing to learn a relationship from
      if (!others.length || others.every(name => /^instagram user$/i.test(name))) continue;
      const group = others.length > 1;
      emit.conversation({
        platform: 'instagram',
        key: thread.key,
        title: group ? thread.title : others[0],
        group,
        with: group ? undefined : nameHandle(others[0]),
      });
      for (const message of thread.messages.sort((a, b) => a.at - b.at)) {
        const mine = isMe(message.sender);
        emit.message({
          platform: 'instagram',
          conversation: thread.key,
          mine,
          sender: mine || !group ? undefined : nameHandle(message.sender),
          at: message.at,
          text: message.text,
          kind: message.kind,
        });
      }
    }

    // Followers, following and close friends are usernames: each is a handle of its own until it is linked
    const close = new Set<string>();
    for (const file of input.files.filter(name => CLOSE.test(name))) {
      for (const username of usernamesIn(parseJson(await input.read(file)))) close.add(username.toLowerCase());
    }
    const listed = new Set<string>();
    for (const file of input.files.filter(name => FOLLOWERS.test(name) || FOLLOWING.test(name) || CLOSE.test(name))) {
      for (const username of usernamesIn(parseJson(await input.read(file)))) listed.add(username);
    }
    for (const username of listed) {
      emit.contact({
        platform: 'instagram',
        handles: [{ platform: 'instagram', kind: 'username', value: username, display: `@${username}`, how: 'seen' }],
        hints: close.has(username.toLowerCase()) ? ['close friend'] : undefined,
      });
    }
    if (!threads.size && !listed.size) {
      throw new TwinError('unreadable', 'No Instagram messages or followers were found in that export.');
    }
  },
};
