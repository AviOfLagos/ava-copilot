import { nameKey } from '../text';
import type { MessageKind, SeenHandle, Settings } from '../types';
import { TwinError } from '../types';
import { decodeText } from './input';
import type { Emit, ImportInput, Importer } from './input';

/**
 * Telegram Desktop's export in JSON ("Export chat history" on one chat, or "Export Telegram data" for the account):
 * a `result.json` holding one chat, or every chat under `chats.list` with the saved contacts beside them. Telegram
 * gives every account a number of its own, so whose message is whose is read from that and never from a name.
 */

const RESULT = /(?:^|\/)result\.json$/;
const EXPORT_NAME = /^(?:ChatExport|DataExport)_/i;
const ONE_TO_ONE = new Set(['personal_chat']);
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
  // Without it the date is the exporting computer's own local time
  const local = Date.parse(asText(message.date));
  return Number.isFinite(local) ? local : null;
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
  const id = typeof record.id === 'number' || typeof record.id === 'string' ? String(record.id) : '';
  if (!id) return null;
  return {
    id,
    name: asText(record.name).trim(),
    type: asText(record.type),
    messages: record.messages.map(asRecord).filter((each): each is Record<string, unknown> => each !== null),
  };
}

const nameHandle = (name: string): SeenHandle => ({ platform: 'telegram', kind: 'name', value: name, display: name });

export const telegram: Importer = {
  kind: 'telegram',
  label: 'Telegram export',

  async detect(input) {
    const found = input.files.filter(file => RESULT.test(file));
    if (!found.length) return 0;
    // The folder Telegram makes is named for what it holds; a bare result.json could be anything until it is read
    if (EXPORT_NAME.test(input.name) || found.some(file => file.split('/').some(part => EXPORT_NAME.test(part)))) {
      return 0.9;
    }
    return input.kind === 'file' || found.includes('result.json') ? 0.55 : 0;
  },

  async read(input: ImportInput, emit: Emit, settings: Settings) {
    const myKeys = new Set(settings.myNames.map(nameKey));
    let chats = 0;
    let unnamed = 0;
    let known = false;
    for (const file of input.files.filter(name => RESULT.test(name)).sort()) {
      let json: Record<string, unknown> | null;
      try {
        json = asRecord(JSON.parse(decodeText(await input.read(file))));
      } catch {
        json = null;
      }
      if (!json) continue;
      const whole = asRecord(json.chats);
      const list = whole ? asArray(whole.list).map(chatOf) : [chatOf(json)];
      const profile = asRecord(json.personal_information);
      if (!whole && !list[0]) continue;
      known = true;
      // The account's own number, when the export is of the whole account
      const myId =
        profile && (typeof profile.user_id === 'number' || typeof profile.user_id === 'string')
          ? `user${profile.user_id}`
          : null;
      const myName = profile ? [asText(profile.first_name), asText(profile.last_name)].join(' ').trim() : '';
      if (myId && myName) emit.me(myName);

      for (const chat of list) {
        if (!chat) continue;
        const group = GROUPS.has(chat.type);
        // Channels, bots and Saved Messages are not conversations with a person
        if (!group && !ONE_TO_ONE.has(chat.type)) continue;
        // An account that was deleted has no name left: no one to link it to
        if (!chat.name) continue;
        const their = `user${chat.id}`;
        const isMine = (message: Record<string, unknown>): boolean | null => {
          const from = asText(message.from_id);
          if (myId) return from === myId;
          // One chat exported on its own: the chat's number is the other person's
          if (!group) return from ? from !== their : null;
          const name = asText(message.from).trim();
          return name ? myKeys.has(nameKey(name)) : null;
        };
        const written = chat.messages.filter(message => asText(message.type) === 'message');
        if (group && !myId && !written.some(message => isMine(message))) {
          // A group on its own names no one as the user
          unnamed += 1;
          continue;
        }
        emit.conversation({
          platform: 'telegram',
          key: chat.id,
          title: chat.name,
          group,
          with: group ? undefined : nameHandle(chat.name),
        });
        chats += 1;
        let saidMe = false;
        for (const message of chat.messages) {
          const service = asText(message.type) !== 'message';
          const mine = service ? false : isMine(message);
          if (mine === null) continue;
          const from = asText(message.from).trim();
          if (mine && !myId && !saidMe && from) {
            emit.me(from);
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
            conversation: chat.id,
            mine,
            sender: mine || !group || !from ? undefined : nameHandle(from),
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
    if (!known) {
      throw new TwinError('unreadable', 'That result.json is not a Telegram export.');
    }
    if (!chats && unnamed) {
      throw new TwinError(
        'needs_name',
        'Ava could not tell which side of this group is you. Add your name as Telegram shows it, then import again.',
      );
    }
    if (!chats) throw new TwinError('unreadable', 'No Telegram chats with a person were found in that export.');
  },
};
