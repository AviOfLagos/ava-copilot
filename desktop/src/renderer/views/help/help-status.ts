import type { DesktopConnectionsReply } from '@protocol';
import type { BrainView } from '../../../shared/ipc';
import type { HelpTask } from './help-content';

/**
 * "What's working", from what Ava Brain already says: the window's own status (`window.ava.brainStatus`, as the rail
 * reads it) and the Connections page's route. No route of its own, no model, nothing stored.
 */

// ok: working; off: not set up or not reachable; hold: waits for his click or scan (amber is only for that)
export type Tone = 'ok' | 'off' | 'hold';

export interface WorkingLine {
  id: string;
  label: string;
  detail: string;
  tone: Tone;
  // The view that sets it up, when it is not working
  view?: string;
}

const WHATSAPP: Record<string, { detail: string; tone: Tone }> = {
  linked: { detail: 'Linked. Write to Ava in your “Message yourself” chat.', tone: 'ok' },
  disconnected: { detail: 'Linked, reconnecting.', tone: 'off' },
  starting: { detail: 'Starting…', tone: 'off' },
  scan: { detail: 'Scan the code with your phone, in Connections › WhatsApp.', tone: 'hold' },
  not_linked: { detail: 'Not linked. Link it in Connections › WhatsApp.', tone: 'off' },
  failed: { detail: 'Not working. Restart it in Connections › WhatsApp.', tone: 'off' },
};

const CALENDAR: Record<string, { detail: string; tone: Tone }> = {
  granted: { detail: 'Ava Brain may read the Mac’s Calendar.', tone: 'ok' },
  not_determined: { detail: 'Not asked yet. Allow it in Connections › Calendar.', tone: 'hold' },
  denied: {
    detail: 'Refused: turn on “Ava Brain” in System Settings › Privacy & Security › Calendars.',
    tone: 'off',
  },
  restricted: { detail: 'Not allowed on this Mac.', tone: 'off' },
  write_only: { detail: 'Ava Brain may only add events: give it Full Access in System Settings.', tone: 'off' },
  unavailable: { detail: 'The Mac’s Calendar cannot be read here.', tone: 'off' },
};

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * One line per part, in the order he would fix them: Ava Brain, Ava's model, the browser, WhatsApp, Calendar,
 * Obsidian, connectors. Without Ava Brain only its own line is known; without the Connections reply (an older Ava
 * Brain, or a failed read) the lines it would give are left out rather than guessed.
 */
export function workingLines(
  brain: BrainView | null,
  connections: DesktopConnectionsReply | null,
  now: number,
): WorkingLine[] {
  if (!brain) return [{ id: 'brain', label: 'Ava Brain', detail: 'Looking for Ava Brain…', tone: 'off' }];
  if (brain.state === 'off') return [{ id: 'brain', label: 'Ava Brain', detail: brain.message, tone: 'off' }];

  const lines: WorkingLine[] = [
    { id: 'brain', label: 'Ava Brain', detail: `Running, version ${brain.version}.`, tone: 'ok' },
    brain.assistantReady
      ? {
          id: 'model',
          label: 'Ava’s model',
          detail: 'Set on this Mac: Ava answers here with the browser closed.',
          tone: 'ok',
        }
      : {
          id: 'model',
          label: 'Ava’s model',
          detail: 'Not set on this Mac yet: until it is, the chat waits for your browser.',
          tone: 'off',
          view: 'models',
        },
    browserLine(brain, connections, now),
  ];

  // The window's own status is read more often than the Connections route
  const whatsapp = WHATSAPP[brain.whatsapp] ?? {
    detail: brain.whatsapp.replace(/_/g, ' '),
    tone: 'off' as Tone,
  };
  lines.push({
    id: 'whatsapp',
    label: 'WhatsApp',
    ...whatsapp,
    view: whatsapp.tone === 'ok' ? undefined : 'connections',
  });
  if (!connections) return lines;

  let calendar = CALENDAR[connections.calendar.access] ?? { detail: connections.calendar.access, tone: 'off' };
  if (connections.calendar.access === 'granted' && connections.mirror && !connections.mirror.calendar.macEnabled) {
    calendar = { detail: 'Allowed on this Mac, but turned off in Connections › Calendar.', tone: 'off' };
  }
  lines.push({
    id: 'calendar',
    label: 'Calendar',
    ...calendar,
    view: calendar.tone === 'ok' ? undefined : 'connections',
  });

  const obsidian = connections.mirror?.obsidian;
  lines.push(
    obsidian?.name
      ? {
          id: 'obsidian',
          label: 'Obsidian',
          detail: obsidian.lastError ? `${obsidian.name}: ${obsidian.lastError}` : `Vault “${obsidian.name}”.`,
          tone: obsidian.lastError ? 'off' : 'ok',
          view: obsidian.lastError ? 'connections' : undefined,
        }
      : { id: 'obsidian', label: 'Obsidian', detail: 'No vault chosen.', tone: 'off', view: 'connections' },
  );

  lines.push(connectorsLine(connections));
  return lines;
}

function browserLine(
  brain: Extract<BrainView, { state: 'on' }>,
  connections: DesktopConnectionsReply | null,
  now: number,
): WorkingLine {
  const label = 'Browser (Ava Copilot)';
  if (brain.browserOpen) {
    return { id: 'browser', label, detail: 'Connected: Ava can read and act on pages.', tone: 'ok' };
  }
  const seen = connections?.receivedAt ?? null;
  const when =
    seen === null
      ? 'It has not been paired with Ava Brain, or has not been open since.'
      : `Last seen ${ago(now - seen)}.`;
  return {
    id: 'browser',
    label,
    // With Ava's own model a closed browser is fine for chat; without it the chat waits for it
    detail: `Closed. ${when} Steps that need a page wait until it is open.`,
    tone: 'off',
  };
}

/** "5 minutes ago", "3 hours ago", "2 days ago". */
export function ago(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 2) return 'just now';
  if (minutes < 90) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function connectorsLine(connections: DesktopConnectionsReply): WorkingLine {
  const list = connections.mirror?.connectors ?? [];
  const base = { id: 'connectors', label: 'Connectors' };
  if (!connections.mirror) {
    return { ...base, detail: 'The browser has not sent its connectors yet.', tone: 'off' };
  }
  if (list.length === 0) return { ...base, detail: 'None added.', tone: 'off', view: 'connections' };
  const connected = list.filter(item => item.status === 'connected').length;
  const signIn = list.filter(item => item.status === 'needs_auth').length;
  const broken = list.filter(item => item.status === 'error').length;
  const parts = [`${connected} of ${list.length} connected`];
  if (signIn) parts.push(`${plural(signIn, 'needs', 'need')} you to sign in`);
  if (broken) parts.push(`${plural(broken, 'has an error', 'have an error')}`);
  return {
    ...base,
    detail: `${parts.join(', ')}.`,
    tone: signIn ? 'hold' : broken ? 'off' : 'ok',
    view: signIn || broken ? 'connections' : undefined,
  };
}

// ─── How do I… ────────────────────────────────────────────────────────────────────────────────────────────────────

const BUILT_IN = new Set(['chat', 'keys', 'agents', 'settings']);

/**
 * A task as this build shows it: a wave 2 view not registered yet falls back to its words for the browser, and the
 * "Take me there" button is offered only for a view that exists.
 */
export function shownTask(task: HelpTask, registered: ReadonlySet<string>): HelpTask & { go: string | null } {
  const exists = (id: string | undefined) => Boolean(id && (BUILT_IN.has(id) || registered.has(id)));
  if (task.view && !exists(task.view) && task.fallback) {
    const view = exists(task.fallbackView) ? task.fallbackView : undefined;
    const browser = task.fallback.startsWith('In the browser');
    return { ...task, where: task.fallback, view, browser, go: view ?? null };
  }
  return { ...task, go: exists(task.view) ? task.view! : null };
}

/** The tasks every word of the query is in (question or answer), as the extension's search does. */
export function matchTasks<T extends Pick<HelpTask, 'q' | 'where'>>(tasks: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tasks.filter(task => words.every(word => `${task.q} ${task.where}`.toLowerCase().includes(word)));
}
