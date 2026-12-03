import { nameKey, normalizeUsername, usernameFromUrl } from '../text';
import type { SeenContact, SeenHandle, Settings } from '../types';
import { TwinError } from '../types';
import { decodeText } from './input';
import type { Emit, ImportInput, Importer } from './input';

/**
 * A contacts file (vCard 2.1, 3.0 or 4.0), as iPhone, Google Contacts and Android export it: each card's name,
 * numbers, emails and the social profiles written on it. Notes, addresses and birthdays are not read.
 */

// A label on the card ("Instagram", "twitter") names the service; an address names it by its host and nothing else,
// so netflix.com is not x.com and a note that mentions Facebook is not a Facebook profile
const LABELS: [RegExp, string][] = [
  [/\binstagram\b/i, 'instagram'],
  [/\btwitter\b|^\s*x\s*$/i, 'x'],
  [/\bsnapchat\b/i, 'snapchat'],
  [/\blinkedin\b/i, 'linkedin'],
  [/\bfacebook\b/i, 'facebook'],
  [/\btiktok\b/i, 'tiktok'],
  [/\btelegram\b/i, 'telegram'],
];
const HOSTS: Record<string, string> = {
  'instagram.com': 'instagram',
  'twitter.com': 'x',
  'x.com': 'x',
  'snapchat.com': 'snapchat',
  'linkedin.com': 'linkedin',
  'facebook.com': 'facebook',
  'fb.com': 'facebook',
  'tiktok.com': 'tiktok',
  't.me': 'telegram',
  'telegram.me': 'telegram',
};

const isAddress = (value: string) => /^(?:https?:\/\/|www\.)|^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(value.trim());

function serviceOfLabel(text: string): string | null {
  for (const part of text.split(/[\s,;]+/)) {
    const found = LABELS.find(([pattern]) => pattern.test(part))?.[1];
    if (found) return found;
  }
  return null;
}

function serviceOfAddress(value: string): string | null {
  if (!isAddress(value)) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`).hostname
      .toLowerCase()
      .replace(/^(?:www|m|mobile)\./, '');
    return HOSTS[host] ?? null;
  } catch {
    return null;
  }
}

interface Property {
  group: string;
  name: string;
  params: Record<string, string>;
  value: string;
}

function decodeQuotedPrintable(value: string): string {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '=' && /^[0-9A-Fa-f]{2}$/.test(value.slice(index + 1, index + 3))) {
      bytes.push(parseInt(value.slice(index + 1, index + 3), 16));
      index += 2;
    } else bytes.push(...Buffer.from(value[index], 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

const unescape = (value: string) =>
  value.replace(/\\([nN,;\\:])/g, (_, char: string) => (char === 'n' || char === 'N' ? '\n' : char));

/** The file's lines as properties, folded lines joined. */
export function parseProperties(text: string): Property[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (/^[ \t]/.test(raw) && lines.length) lines[lines.length - 1] += raw.slice(1);
    // vCard 2.1 breaks a quoted-printable value with "=" at the line's end
    else if (
      lines.length &&
      /ENCODING=QUOTED-PRINTABLE/i.test(lines[lines.length - 1]) &&
      lines[lines.length - 1].endsWith('=')
    ) {
      lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + raw;
    } else lines.push(raw);
  }
  const properties: Property[] = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const [head, ...paramParts] = line.slice(0, colon).split(';');
    const dot = head.lastIndexOf('.');
    const params: Record<string, string> = {};
    for (const part of paramParts) {
      const equals = part.indexOf('=');
      // vCard 2.1 writes bare types: TEL;CELL
      if (equals < 0) params.TYPE = params.TYPE ? `${params.TYPE},${part}` : part;
      else {
        const key = part.slice(0, equals).toUpperCase();
        const value = part.slice(equals + 1).replace(/^"|"$/g, '');
        params[key] = params[key] ? `${params[key]},${value}` : value;
      }
    }
    let value = line.slice(colon + 1);
    if (/QUOTED-PRINTABLE/i.test(params.ENCODING ?? '')) value = decodeQuotedPrintable(value);
    properties.push({
      group: dot > 0 ? head.slice(0, dot).toLowerCase() : '',
      name: (dot > 0 ? head.slice(dot + 1) : head).toUpperCase(),
      params,
      value,
    });
  }
  return properties;
}

function profileHandle(service: string, value: string, user?: string): SeenHandle | null {
  const written = (user || value).replace(/^x-apple:/i, '').trim();
  // An address must be plainly one profile of that service; anything else on the line is not an account
  const cleaned = isAddress(written)
    ? serviceOfAddress(written) === service
      ? usernameFromUrl(written)
      : null
    : normalizeUsername(written);
  if (!cleaned) return null;
  return { platform: service, kind: 'username', value: cleaned, display: `@${cleaned}`, how: 'profile' };
}

/** The cards of a contacts file. */
export function parseVcards(text: string): SeenContact[] {
  const contacts: SeenContact[] = [];
  let card: Property[] | null = null;
  for (const property of parseProperties(text)) {
    if (property.name === 'BEGIN' && /^vcard$/i.test(property.value.trim())) card = [];
    else if (property.name === 'END' && /^vcard$/i.test(property.value.trim())) {
      if (card) {
        const contact = contactOf(card);
        if (contact) contacts.push(contact);
      }
      card = null;
    } else card?.push(property);
  }
  return contacts;
}

function contactOf(card: Property[]): SeenContact | null {
  const labels = new Map<string, string>();
  for (const property of card) {
    if (property.name === 'X-ABLABEL' && property.group) labels.set(property.group, unescape(property.value));
  }
  let name = '';
  let structured = '';
  const handles: SeenHandle[] = [];
  const hints: string[] = [];
  for (const property of card) {
    const value = unescape(property.value).trim();
    if (!value) continue;
    const type = `${property.params.TYPE ?? ''} ${property.params['X-SERVICE-TYPE'] ?? ''} ${labels.get(property.group) ?? ''}`;
    switch (property.name) {
      case 'FN':
        name = value;
        break;
      case 'N': {
        const [family = '', given = '', middle = ''] = property.value.split(';').map(part => unescape(part).trim());
        structured = [given, middle, family].filter(Boolean).join(' ');
        break;
      }
      case 'TEL':
        handles.push({ platform: 'contacts', kind: 'phone', value: value.replace(/^tel:/i, ''), how: 'profile' });
        break;
      case 'EMAIL':
        handles.push({ platform: 'contacts', kind: 'email', value, how: 'profile' });
        break;
      case 'ORG':
        hints.push(`org: ${value.split(';').filter(Boolean).join(', ')}`);
        break;
      case 'TITLE':
        hints.push(`title: ${value}`);
        break;
      case 'CATEGORIES':
        for (const category of value.split(',')) if (category.trim()) hints.push(category.trim());
        break;
      case 'X-ABRELATEDNAMES':
        break;
      case 'X-SOCIALPROFILE':
      case 'IMPP':
      case 'URL': {
        const service = serviceOfAddress(value) ?? serviceOfLabel(type);
        const handle = service ? profileHandle(service, value, property.params['X-USER']) : null;
        if (handle) handles.push(handle);
        break;
      }
      default: {
        // X-INSTAGRAM, X-TWITTER and the like
        const service = /^X-/.test(property.name) ? serviceOfLabel(property.name.slice(2)) : null;
        const handle = service ? profileHandle(service, value) : null;
        if (handle) handles.push(handle);
      }
    }
  }
  const shown = name || structured;
  if (!shown && !handles.length) return null;
  // A card with only a name links nothing and teaches nothing
  if (!handles.length) return null;
  return { platform: 'contacts', name: shown || undefined, handles, hints };
}

export const contacts: Importer = {
  kind: 'contacts',
  label: 'Contacts',

  async detect(input) {
    const cards = input.files.filter(file => /\.vcf$/i.test(file));
    if (!cards.length) return 0;
    return input.kind === 'file' ? 0.95 : 0.5;
  },

  async read(input: ImportInput, emit: Emit, settings: Settings) {
    const mine = new Set(settings.myNames.map(nameKey));
    let found = 0;
    for (const file of input.files.filter(name => /\.vcf$/i.test(name))) {
      for (const contact of parseVcards(decodeText(await input.read(file)))) {
        // The user's own card is not a person they write to
        if (contact.name && mine.has(nameKey(contact.name))) continue;
        emit.contact(contact);
        found += 1;
      }
    }
    if (!found) throw new TwinError('unreadable', 'No contacts were found in that file.');
  },
};
