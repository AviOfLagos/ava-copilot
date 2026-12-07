/**
 * Auto mode in the window (#211, the extension's #188): his "don't ask me in this chat". What would ask him goes ahead
 * and is marked in the chat, except what always asks. Plain code decides, never the model.
 *
 * Always asks, Auto or not:
 * - a send to another person (send_whatsapp asks in its own code; that rule is in code, not here);
 * - a connected service's tool unless its name plainly says it looks or makes something (autoStillAsks);
 * - anything in a turn that read outside content: a page or file cannot widen what goes ahead.
 *
 * The switch is written only by his click in the window (chats.auto route). Nothing a page, file or model says can
 * turn it on, and an agent's or routine's run never uses it.
 */

// Words in a service tool's name that keep its ask in Auto mode; read as separate words in snake, kebab or camel case
const ALWAYS_ASKS = [
  'send',
  'reply',
  'forward',
  'post',
  'publish',
  'tweet',
  'message',
  'email',
  'mail',
  'invite',
  'share',
  'comment',
  'delete',
  'remove',
  'trash',
  'destroy',
  'purge',
  'archive',
  'pay',
  'payment',
  'purchase',
  'buy',
  'order',
  'charge',
  'refund',
  'transfer',
  'checkout',
  'permission',
  'permissions',
  'access',
  'grant',
  'revoke',
  'role',
  'password',
  'token',
];

// Words that say a tool only looks, or makes or changes his own things: the only ones Auto lets through
const GOES_AHEAD = [
  'get',
  'list',
  'search',
  'find',
  'read',
  'view',
  'fetch',
  'query',
  'lookup',
  'look',
  'describe',
  'show',
  'count',
  'check',
  'create',
  'add',
  'update',
  'edit',
  'set',
  'draft',
  'save',
  'rename',
  'label',
  'tag',
];

const words = (name: string) =>
  name
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const singular = (word: string) => word.replace(/e?s$/, '');

/**
 * Whether a connected service's tool keeps asking him in Auto mode. It goes ahead only when its name holds a word that
 * says it looks or makes something, and nothing that says it sends, deletes, pays or changes access (matched inside
 * the whole name too, so "SENDEMAIL" asks). Anything else, unknown names included, asks.
 */
export function autoStillAsks(toolName: string): boolean {
  const parts = words(toolName);
  if (!parts.length) return true;
  const joined = parts.join('');
  if (ALWAYS_ASKS.some(word => word.length >= 4 && joined.includes(word))) return true;
  if (parts.some(part => ALWAYS_ASKS.includes(part) || ALWAYS_ASKS.includes(singular(part)))) return true;
  return !parts.some(part => GOES_AHEAD.includes(part) || GOES_AHEAD.includes(singular(part)));
}

/** What the window says still asks while Auto is on. */
export const AUTO_STILL_ASKS =
  'Sending to someone, posting, deleting, paying, changing who has access, and anything after Ava read a page or file still ask you.';
