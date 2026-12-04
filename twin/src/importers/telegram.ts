import { nameKey } from '../text';
import type { MessageKind, SeenHandle, Settings } from '../types';
import { TwinError } from '../types';
import { decodeText } from './input';
import type { Emit, ImportInput, Importer } from './input';

/**
 * Telegram Desktop's export in JSON ("Export chat history" on one chat, or "Export Telegram data" for the account):
 * a `result.json` holding one chat, or every chat under `chats.list` with the saved contacts beside them. Telegram
 * gives every account a number of its own, so whose message is whose is read from that. A name is used only for
 * a group exported alone, and then only when one account in it carries the user's name; where the numbers or the
 * names leave a doubt, the chat is not read.
 */

const RESULT = /(?:^|\/)result\.json$/;
const EXPORT_NAME = /^(?:ChatExport|DataExport)_/i;
const ONE_TO_ONE = new Set(['personal_chat']);
// A lone result.json this small is opened to see whether it is Telegram's; a larger one is taken on its name
const PEEK_BYTES_MAX = 32 * 1024 * 1024;
const GROUPS = new Set(['private_group', 'private_supergroup', 'public_supergroup']);
// A photo, a voice note, a sticker, a file: something was sent, but not words
const MEDIA_FIELDS = [
  'photo',
  'file',
  'media_type',
  'sticker_emoji',
  'location_information',
  'contact_information',
  'poll',
];

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A message's words: Telegram writes plain text as a string and anything with a link or a mention as parts. */
export function telegramText(value: unknown): string {
  if (typeof value === 'string') return value;
  return asArray(value)
    .map(part => (typeof part === 'string' ? part : asText(asRecord(part)?.text)))
    .join('');
}

function timeOf(message: Record<string, unknown>): number | null {
  const unix = Number(message.date_unixtime);
  if (Number.isFinite(unix) && unix > 0) return unix * 1000;
  // Without it the date is the exporting computer's own clock with no zone. It is read as if it were UTC, so that
  // the same export read again, on a computer set to another zone, gives the same times and adds nothing
  const written = asText(message.date);
  const local = Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(written) ? written : `${written}Z`);
  return Number.isFinite(local) ? local : null;
}

/** Who sent a message, as "user<number>"; '' when it was not a person's account (a channel, a group posting as itself). */
function senderOf(message: Record<string, unknown>): string {
  const from = message.from_id;
  // Older exports wrote the bare number
  if (typeof from === 'number' && Number.isFinite(from)) return `user${from}`;
  return typeof from === 'string' && /^user\d+$/.test(from) ? from : '';
}

interface Chat {
  id: string;
  name: string;
  type: string;
  messages: Record<string, unknown>[];
}

function chatOf(value: unknown): Chat | null {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.messages)) return null;
  const id = typeof record.id === 'number' || typeof record.id === 'string' ? String(record.id).trim() : '';
  if (!id) return null;
  return {
    id,
    name: asText(record.name).trim(),
    type: asText(record.type),
    messages: record.messages.map(asRecord).filter((each): each is Record<string, unknown> => each !== null),
  };
}

/** The people's accounts that wrote in a chat. */
const writers = (chat: Chat): Set<string> =>
  new Set(
    chat.messages
      .filter(message => asText(message.type) === 'message')
      .map(senderOf)
      .filter(Boolean),
  );

/**
 * In a chat with one person, the user's account: the chat's own number is the other person's, so the user is the
 * one other account that wrote. '' when only the other person wrote; null when the numbers do not add up (the
 * chat's number is not among the writers, or a third account is), which is never guessed at.
 */
function mineIn(chat: Chat): string | null {
  if (!/^\d+$/.test(chat.id)) return null;
  const wrote = writers(chat);
  if (!wrote.has(`user${chat.id}`) || wrote.size > 2) return null;
  return [...wrote].find(each => each !== `user${chat.id}`) ?? '';
}

/** The accounts in a chat that wrote under one of the user's names. */
const namedMine = (chat: Chat, myKeys: ReadonlySet<string>): Set<string> =>
  new Set(
    chat.messages
      .filter(message => asText(message.type) === 'message' && myKeys.has(nameKey(asText(message.from))))
      .map(senderOf)
      .filter(Boolean),
  );

/**
 * The user's account in a chat: '' when they did not write in it, null when it cannot be told (the chat is then not
 * read). By number wherever the numbers settle it. By the user's name where they do not (a chat whose number is not
 * among its two writers, a group with no account known, exports that disagree about the account), and only when one
 * account alone carries that name. A chat with one person who carries the user's own name is never read without
 * the account stated: it may be the other person's export of the same chat.
 */
function mineOf(
  chat: Chat,
  group: boolean,
  myId: string,
  myKeys: ReadonlySet<string>,
  doubted: boolean,
): string | null {
  const wrote = writers(chat);
  if (group && myId) return myId;
  if (!group) {
    const their = /^\d+$/.test(chat.id) ? `user${chat.id}` : '';
    if (myId) {
      // With the user's account known, a chat with one person holds those two accounts and no other
      return their && their !== myId && [...wrote].every(id => id === myId || id === their) ? myId : null;
    }
    if (wrote.size > 2 || myKeys.has(nameKey(chat.name))) return null;
    const here = mineIn(chat);
    // Only the other person wrote: nothing is the user's, whoever they are
    if (here === '') return '';
    if (here && !doubted) return here;
    // The numbers do not settle it, or the exports disagree: the name must say the same
    const named = namedMine(chat, myKeys);
    if (named.size !== 1) return null;
    return here === null || named.has(here) ? [...named][0] : null;
  }
  const named = namedMine(chat, myKeys);
  return named.size === 1 ? [...named][0] : null;
}

const nameHandle = (name: string): SeenHandle => ({ platform: 'telegram', kind: 'name', value: name, display: name });

export const telegram: Importer = {
  kind: 'telegram',
  label: 'Telegram export',

  async detect(input) {
    const found = input.files.filter(file => RESULT.test(file));
    if (!found.length) return 0;
    // The folder Telegram makes is named for what it holds
    if (EXPORT_NAME.test(input.name) || found.some(file => file.split('/').some(part => EXPORT_NAME.test(part)))) {
      return 0.9;
    }
    // A bare result.json could be anything: it is Telegram's only when it has a chat's shape
    if (!found.includes('result.json') && input.kind !== 'file') return 0;
    const file = input.kind === 'file' ? found[0] : 'result.json';
    const size = input.kind === 'file' ? Number(input.stamp.split(':')[0]) : 0;
    if (input.kind !== 'file' || size > PEEK_BYTES_MAX) return 0.55;
    let json: Record<string, unknown> | null = null;
    try {
      json = asRecord(JSON.parse(decodeText(await input.read(file))));
    } catch {
      return 0;
    }
    return json && (asRecord(json.chats) ? Array.isArray(asRecord(json.chats)?.list) : chatOf(json)?.type) ? 0.9 : 0;
  },

  async read(input: ImportInput, emit: Emit, settings: Settings) {
    const myKeys = new Set(settings.myNames.map(nameKey));
    // Every export in the input is opened first: a chat with one person, exported beside a group, says which
    // account is the user's in both
    const exports: { json: Record<string, unknown>; list: Chat[]; stated: string }[] = [];
    for (const file of input.files.filter(name => RESULT.test(name)).sort()) {
      // A file too large to read says so itself; only what is not JSON is "not an export"
      const bytes = await input.read(file);
      let json: Record<string, unknown> | null;
      try {
        json = asRecord(JSON.parse(decodeText(bytes)));
      } catch {
        json = null;
      }
      if (!json) continue;
      const whole = asRecord(json.chats);
      const list = (whole ? asArray(whole.list).map(chatOf) : [chatOf(json)]).filter(
        (chat): chat is Chat => chat !== null,
      );
      if (!whole && !list.length) continue;
      const id = asRecord(json.personal_information)?.user_id;
      const stated =
        (typeof id === 'number' && Number.isFinite(id)) || (typeof id === 'string' && /^\d+$/.test(id))
          ? `user${id}`
          : '';
      exports.push({ json, list, stated });
    }
    if (!exports.length) throw new TwinError('unreadable', 'That result.json is not a Telegram export.');

    // The user's account, for the exports that do not state it: the one another export states, or the one account
    // that wrote, besides the other person, in the chats with one person. Chats whose numbers do not add up say
    // nothing. When the exports name more than one account they disagree about who the user is (or one was made
    // by someone else), and then no account is taken on the numbers alone
    const seen = new Set<string>();
    for (const each of exports) {
      if (each.stated) {
        seen.add(each.stated);
        continue;
      }
      for (const chat of each.list) {
        // A chat named for the user may be the other person's export of it: its numbers say nothing here
        if (!ONE_TO_ONE.has(chat.type) || !chat.name || myKeys.has(nameKey(chat.name))) continue;
        const here = mineIn(chat);
        if (here) seen.add(here);
      }
    }
    const worked = seen.size === 1 ? [...seen][0] : '';
    const disagree = seen.size > 1;

    let chats = 0;
    let unnamed = 0;
    let namesakes = 0;
    for (const { json, list, stated } of exports) {
      const myId = stated || worked;
      const profile = asRecord(json.personal_information);
      const myName = stated && profile ? [asText(profile.first_name), asText(profile.last_name)].join(' ').trim() : '';
      if (myName) emit.me(myName);

      for (const chat of list) {
        const group = GROUPS.has(chat.type);
        // Channels, bots and Saved Messages are not conversations with a person
        if (!group && !ONE_TO_ONE.has(chat.type)) continue;
        // An account that was deleted has no name left: no one to link it to
        if (!chat.name) continue;
        const mine = mineOf(chat, group, myId, myKeys, disagree && !stated);
        if (mine === null) {
          // A name does not help where the other person carries the user's own
          if (!group && !myId && myKeys.has(nameKey(chat.name))) namesakes += 1;
          else unnamed += 1;
          continue;
        }
        // A group no one else wrote in has no one to learn about
        if (group && ![...writers(chat)].some(id => id !== mine)) continue;
        // People, groups and supergroups are numbered apart, and can carry the same number
        const key = `${!group ? 'user' : chat.type === 'private_group' ? 'chat' : 'channel'}${chat.id}`;
        emit.conversation({
          platform: 'telegram',
          key,
          title: chat.name,
          group,
          with: group ? undefined : nameHandle(chat.name),
        });
        chats += 1;
        let saidMe = false;
        for (const message of chat.messages) {
          const service = asText(message.type) !== 'message';
          const from = service ? '' : senderOf(message);
          // A channel's post or a group posting as itself is no one's words
          if (!service && !from) continue;
          const isMine = !service && from === mine;
          const name = asText(message.from).trim();
          if (isMine && !saidMe && name && !myName) {
            emit.me(name);
            saidMe = true;
          }
          const text = telegramText(message.text).trim();
          let kind: MessageKind = 'text';
          if (service) kind = 'system';
          else if (!text) kind = MEDIA_FIELDS.some(field => field in message) ? 'media' : 'system';
          // A forwarded message is someone else's words, whoever passed it on
          else if ('forwarded_from' in message) kind = 'media';
          emit.message({
            platform: 'telegram',
            conversation: key,
            mine: isMine,
            sender: isMine || !group || !name ? undefined : nameHandle(name),
            at: timeOf(message),
            text: kind === 'system' ? '' : text,
            kind,
          });
        }
      }

      for (const raw of asArray(asRecord(json.contacts)?.list)) {
        const contact = asRecord(raw);
        const phone = asText(contact?.phone_number).trim();
        const name = [asText(contact?.first_name), asText(contact?.last_name)].join(' ').trim();
        if (!phone || !name) continue;
        emit.contact({ name, handles: [{ platform: 'contacts', kind: 'phone', value: phone, how: 'profile' }] });
      }
    }
    if (!chats && unnamed) {
      throw new TwinError(
        'needs_name',
        'Ava could not tell which side of this chat is you. Add your name as Telegram shows it, then import again. If it is already there, export your whole Telegram account instead (Settings, Advanced, Export Telegram data): it says which account is yours.',
      );
    }
    if (!chats && namesakes) {
      throw new TwinError(
        'unreadable',
        'This chat is with someone who carries your name, so Ava cannot tell which side is you. Export your whole Telegram account instead (Settings, Advanced, Export Telegram data): it says which account is yours.',
      );
    }
    if (!chats) throw new TwinError('unreadable', 'No Telegram chats with a person were found in that export.');
  },
};
