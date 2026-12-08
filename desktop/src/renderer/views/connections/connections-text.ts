import { widensAccess } from '@protocol';
import type {
  CalendarAccess,
  ConnectionsChange,
  ConnectionsMirror,
  DesktopConnectionsReply,
  MirrorConnector,
  MirrorTool,
  WhatsAppStatus,
} from '@protocol';

/**
 * The Connections view's words (docs/desktop-port.md §3, connections), the same as the extension's Connections page and
 * in its order, so he finds things in the same place in both. Plain functions, tested on their own.
 */

export const SECTIONS = {
  connectors: 'Connectors in your browser',
  obsidian: 'Obsidian',
  calendar: 'Calendar',
  brain: 'Ava Brain (Mac)',
  whatsapp: 'WhatsApp (Ava messages you)',
} as const;

export const STATUS_WORDS: Record<MirrorConnector['status'], string> = {
  connected: 'Connected',
  needs_auth: 'Needs sign-in',
  error: 'Not working',
  disabled: 'Off',
};

export const POLICY_WORDS: Record<MirrorTool['policy'], string> = {
  off: 'Off',
  approve: 'Ask first',
  read: 'Always allow',
};

export function toolHint(tool: MirrorTool): string {
  const parts = [tool.description || tool.title || ''];
  if (tool.state === 'new') parts.push('New: off until you choose');
  if (tool.state === 'changed') parts.push('Changed since you chose: off until you look again');
  if (tool.state === 'missing') parts.push('The server no longer offers it');
  if (tool.readOnly) parts.push('Its server says it only reads');
  return parts.filter(Boolean).join(' · ');
}

export function connectorHint(connector: MirrorConnector): string {
  const parts = [STATUS_WORDS[connector.status]];
  if (connector.host) parts.push(connector.host);
  parts.push(`${connector.tools.length} tools`);
  if (connector.workspaces === 0) parts.push('in no workspace yet: choose them in the browser');
  if (connector.status === 'needs_auth') parts.push('sign in from the browser’s Connectors');
  if (connector.lastError) parts.push(connector.lastError);
  return parts.join(' · ');
}

/** The tool's policy before a change, for whether the change widens access. */
export function policyBefore(mirror: ConnectionsMirror | null, change: ConnectionsChange): MirrorTool['policy'] | null {
  if (change.kind !== 'tool-policy') return null;
  const connector = mirror?.connectors.find(item => item.id === change.id);
  return connector?.tools.find(item => item.tool === change.tool)?.policy ?? null;
}

/**
 * The change as Ava Brain will keep it: a calendar or vault change merges into one still waiting for the browser
 * (companion/src/connections/store.ts), and it is that merge Ava Brain asks the second click for.
 */
export function withPending(
  reply: Pick<DesktopConnectionsReply, 'pending'>,
  change: ConnectionsChange,
): ConnectionsChange {
  if (change.kind !== 'calendar' && change.kind !== 'obsidian') return change;
  const waitingChange = reply.pending.find(item => item.change.kind === change.kind)?.change;
  if (!waitingChange) return change;
  const fresh = Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined));
  return { ...waitingChange, ...fresh } as ConnectionsChange;
}

/** The Mac calendars Ava reads, counting a choice still waiting for the browser (null: all of them). */
export function chosenCalendars(reply: DesktopConnectionsReply): string[] | null {
  const waitingChange = reply.pending.find(item => item.change.kind === 'calendar')?.change;
  if (waitingChange?.kind === 'calendar' && waitingChange.macCalendarIds !== undefined) {
    return waitingChange.macCalendarIds;
  }
  return reply.mirror?.calendar.macCalendarIds ?? null;
}

/** The calendars after he turns one on or off: only ones still on this Mac, and null when that is all of them. */
export function toggledCalendars(reply: DesktopConnectionsReply, id: string, on: boolean): string[] | null {
  const all = reply.calendar.calendars.map(item => item.id);
  const current = (chosenCalendars(reply) ?? all).filter(item => all.includes(item));
  const next = on ? [...new Set([...current, id])] : current.filter(item => item !== id);
  return next.length === all.length ? null : next;
}

// A change the browser could not make is shown this long, then the page is clean again
export const FAILED_SHOWN_MS = 10 * 60_000;
export const recentFailure = (reply: Pick<DesktopConnectionsReply, 'failed'>, now: number) =>
  reply.failed.find(item => now - item.at < FAILED_SHOWN_MS) ?? null;

/** What his second click says yes to, or null when the change needs no second click. */
export function confirmWords(mirror: ConnectionsMirror | null, change: ConnectionsChange): string | null {
  if (!widensAccess(change, policyBefore(mirror, change))) return null;
  switch (change.kind) {
    case 'connector-add':
      return `Add ${change.name}? Ava can use its tools once you choose them.`;
    case 'connector-enabled':
      return 'Turn it on? Its tools run again as you chose them.';
    case 'tool-policy':
      return change.policy === 'read'
        ? `Let ${change.tool} run without asking? Each call no longer waits for your click.`
        : `Turn ${change.tool} on? Each call waits for your click.`;
    case 'obsidian':
      return change.vault
        ? `Let Ava read and write the vault ${change.vault.name}?`
        : 'Read your notes into memory? Ava reads notes outside her own folder.';
    case 'calendar':
      return 'Let Ava read your Mac’s Calendar?';
    default:
      return 'Give Ava this access?';
  }
}

/** Whether a change from this window still waits for the browser, for a thing (connector, tool, calendar, vault). */
export function waiting(reply: DesktopConnectionsReply, match: (change: ConnectionsChange) => boolean): boolean {
  return reply.pending.some(item => match(item.change));
}

export function connectorUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return 'That is not a web address.';
  }
  if (url.username || url.password) return 'Leave the user name and password out of the address.';
  if (url.search || url.hash) return 'An address with ? or # in it may carry a key: add this server in the browser.';
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
  return 'Use an https:// address (plain http:// only for this computer).';
}

export const CALENDAR_WORDS: Record<CalendarAccess, string> = {
  granted: 'Allowed',
  not_determined: 'Not asked yet',
  denied: 'Refused: turn on “Ava Brain” in System Settings › Privacy & Security › Calendars',
  restricted: 'Not allowed on this Mac',
  write_only: 'Ava Brain may only add events: give it Full Access in System Settings › Privacy & Security › Calendars',
  unavailable: 'The Mac’s Calendar cannot be read here.',
};

export const WHATSAPP_WORDS: Record<WhatsAppStatus['state'], string> = {
  not_linked: 'Not linked',
  starting: 'Starting…',
  scan: 'Scan the code with your phone',
  linked: 'Linked',
  disconnected: 'Linked, reconnecting',
  failed: 'Not working',
};

/** "2 min ago" for when something last worked. */
export function agoWords(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

/** WhatsApp's state, its number and, once it has carried a message, when it last worked: "last worked 2 min ago". */
export function whatsappLine(status: WhatsAppStatus, now: number = Date.now()): string {
  const parts = [WHATSAPP_WORDS[status.state]];
  if (status.number) parts.push(`+${status.number}`);
  const last = Math.max(status.lastInAt ?? 0, status.lastOutAt ?? 0);
  if (last > 0 && status.state !== 'not_linked') parts.push(`last worked ${agoWords(last, now)}`);
  if (status.message) parts.push(status.message);
  return parts.join(' · ');
}

// The browser sends at least once a minute while open; after this its picture is said to be old
export const STALE_MS = 3 * 60_000;

export function freshness(reply: Pick<DesktopConnectionsReply, 'receivedAt'>, now: number): string | null {
  if (reply.receivedAt === null) {
    return 'Your connections are kept by Ava in your browser. Open your browser and they show up here.';
  }
  const minutes = Math.round((now - reply.receivedAt) / 60_000);
  if (now - reply.receivedAt < STALE_MS) return null;
  const when = minutes < 90 ? `${minutes} minutes ago` : `${Math.round(minutes / 60)} hours ago`;
  return `This is how it looked ${when}, when your browser was last open. What you change here is done once your browser opens.`;
}

/** "Up 3 h" for Ava Brain's own line. */
export function uptime(startedAt: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - startedAt) / 60_000));
  if (minutes < 60) return `up ${minutes} min`;
  if (minutes < 48 * 60) return `up ${Math.round(minutes / 60)} h`;
  return `up ${Math.round(minutes / 1440)} days`;
}

/** A vault's folder, short: "~/" for the home folder, and only its last folders when long. */
export function shortPath(path: string): string {
  const home = path.replace(/^\/Users\/[^/]+\//, '~/');
  if (home.length <= 60) return home;
  const parts = home.split('/').filter(Boolean);
  return `…/${parts.slice(-2).join('/')}`;
}
