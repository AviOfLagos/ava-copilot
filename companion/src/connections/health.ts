import type {
  AssistantModel,
  CalendarAccess,
  ConnectionFix,
  ConnectionHealth,
  ConnectionId,
  ConnectionsMirror,
  DockerState,
  ObsidianVault,
  WhatsAppStatus,
} from '@protocol';
import type { Logger } from '../log';
import { isLocal } from '../models/routes';

/**
 * Connection health (#12): whether each connection Ava Brain can see still works, in plain words with its one fix,
 * and an Inbox item when one stops working, so a connection never fails quietly. Plain code, no model.
 *
 * What is kept across restarts and updates is only when each one last worked and the Inbox item it filed (ava.db
 * setting `connection-health`): a connection that worked before an update and not after it is a drop, and is filed.
 */

// Where he allows the Calendar again once macOS has asked
export const CALENDAR_PRIVACY_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars';
export const CONNECTION_HEALTH_SETTING = 'connection-health';
// The first check waits for Ava Brain's own start (WhatsApp, the vaults), then one every two minutes
export const HEALTH_FIRST_MS = 45_000;
export const HEALTH_EVERY_MS = 2 * 60_000;
// Down this many checks in a row before the Inbox hears of it: a WhatsApp line that drops and comes back is not news
export const DOWN_CHECKS = 2;

const NAMES: Record<ConnectionId, string> = {
  browser: 'Connectors in your browser',
  obsidian: 'Obsidian',
  calendar: 'Calendar',
  ollama: 'Ava’s model on this Mac',
  docker: 'Docker',
  whatsapp: 'WhatsApp',
};

const item = (
  id: ConnectionId,
  state: ConnectionHealth['state'],
  line: string,
  fix: { fix: ConnectionFix; label: string } | null = null,
): ConnectionHealth => ({
  id,
  name: NAMES[id],
  state,
  line: line.slice(0, 300),
  fix: fix?.fix ?? null,
  fixLabel: fix?.label ?? null,
  okAt: null,
});

/** The browser's connectors, from the picture it last sent. */
export function browserHealth(mirror: ConnectionsMirror | null): ConnectionHealth {
  const on = (mirror?.connectors ?? []).filter(connector => connector.status !== 'disabled');
  if (!mirror || !on.length) return item('browser', 'off', 'No connector is on in your browser.');
  const signIn = on.filter(connector => connector.status === 'needs_auth').map(connector => connector.name);
  const broken = on.filter(connector => connector.status === 'error').map(connector => connector.name);
  if (signIn.length)
    return item('browser', 'attention', `Sign in again in your browser’s Connectors: ${signIn.join(', ')}.`);
  if (broken.length)
    return item('browser', 'attention', `Not working: ${broken.join(', ')}. Look at it in your browser’s Connectors.`);
  return item('browser', 'ok', on.length === 1 ? '1 connector working.' : `${on.length} connectors working.`);
}

/**
 * The vault Ava Brain reads and writes. The browser's picture names a vault only when it uses Ava Brain's: one named
 * there that Ava Brain no longer has is the "vault gone after an update" case, never OK.
 */
export function obsidianHealth(
  vaults: { chosen: ObsidianVault | null } | null,
  mirror: ConnectionsMirror | null,
): ConnectionHealth {
  // The vaults could not be read: not working, never "not set up" (that would close his Inbox item)
  if (!vaults)
    return item('obsidian', 'attention', 'Ava Brain could not read your vaults. It tries again in two minutes.');
  const chosen = vaults.chosen;
  const browser = mirror?.obsidian;
  if (!chosen) {
    return browser?.vaultId
      ? item(
          'obsidian',
          'attention',
          `Ava Brain no longer has the vault “${browser.name ?? 'Obsidian'}”. Choose it again under Obsidian below.`,
        )
      : item('obsidian', 'off', 'No vault chosen.');
  }
  if (!chosen.usable)
    return item(
      'obsidian',
      'attention',
      `The vault folder “${chosen.name}” is not on this Mac any more. Choose your vault again under Obsidian below.`,
    );
  if (browser?.vaultId === chosen.id && browser.lastError)
    return item('obsidian', 'attention', `Notes did not sync: ${browser.lastError}`);
  return item('obsidian', 'ok', `Vault “${chosen.name}” on this Mac.`);
}

/** The Mac's Calendar, as Ava Brain reads it. */
export function calendarHealth(
  read: { access: CalendarAccess; lost?: boolean },
  mirror: ConnectionsMirror | null,
): ConnectionHealth {
  const wanted = mirror?.calendar.macEnabled === true;
  if (read.access === 'granted') return item('calendar', 'ok', 'Ava reads your Mac’s Calendar.');
  if (read.lost)
    return item('calendar', 'attention', 'macOS took Calendar access back. Allow it again.', {
      fix: 'allow_calendar',
      label: 'Allow Calendar again',
    });
  if (!wanted || read.access === 'restricted') return item('calendar', 'off', 'Ava does not read your Mac’s Calendar.');
  if (read.access === 'unavailable')
    return item('calendar', 'attention', 'The Mac’s Calendar did not answer. Ava tries again in two minutes.');
  return item(
    'calendar',
    'attention',
    read.access === 'write_only'
      ? 'Ava may only add events: give her Full Access to your Calendar.'
      : 'Ava may not read your Calendar yet.',
    { fix: 'allow_calendar', label: 'Allow Calendar' },
  );
}

const OLLAMA_PORT = '11434';
const LMSTUDIO_PORT = '1234';

/** Ava's model, when it runs on this Mac (Ollama or LM Studio). */
export function localModelHealth(
  model: AssistantModel | null,
  check: { answering: boolean; message: string } | null,
): ConnectionHealth {
  if (!model || !isLocal(model.baseUrl)) return item('ollama', 'off', 'Ava’s model is not on this Mac.');
  const port = new URL(model.baseUrl).port;
  const lmstudio = model.provider === 'lmstudio' || port === LMSTUDIO_PORT;
  const app = lmstudio ? 'LM Studio' : model.provider === 'ollama' || port === OLLAMA_PORT ? 'Ollama' : null;
  const named = { ...item('ollama', 'ok', ''), name: app ?? NAMES.ollama };
  if (check?.answering) return { ...named, line: `${model.model} answers.` };
  const fix = app ? { fix: (lmstudio ? 'open_lmstudio' : 'open_ollama') as ConnectionFix, label: `Open ${app}` } : null;
  const why = check?.message === 'Nothing answered at its address.' && app ? `${app} is not running.` : check?.message;
  return {
    ...named,
    state: 'attention',
    line: (why ?? 'It did not answer.').slice(0, 300),
    fix: fix?.fix ?? null,
    fixLabel: fix?.label ?? null,
  };
}

/** Docker, for Ava's sandbox. Not installed is not set up, not broken. */
export function dockerHealth(docker: DockerState): ConnectionHealth {
  const name = docker.runtime === 'colima' ? 'Docker (Colima)' : NAMES.docker;
  if (docker.state === 'up')
    return { ...item('docker', 'ok', docker.version ? `Running, version ${docker.version}.` : 'Running.'), name };
  if (docker.state === 'missing') return { ...item('docker', 'off', 'Docker is not installed on this Mac.'), name };
  return {
    ...item('docker', 'attention', `${name} is not running.`, { fix: 'start_docker', label: 'Start Docker' }),
    name,
  };
}

/** WhatsApp, Ava's line to him. */
export function whatsappHealth(status: WhatsAppStatus): ConnectionHealth {
  switch (status.state) {
    case 'not_linked':
      return item('whatsapp', 'off', 'Not linked.');
    case 'linked':
      return status.needsFirstMessage
        ? item('whatsapp', 'attention', 'Send Ava’s number one message from your phone, then she can write to you.')
        : item('whatsapp', 'ok', status.number ? `Linked as +${status.number}.` : 'Linked.');
    case 'starting':
      return item('whatsapp', 'attention', 'Starting…');
    case 'scan':
      return item(
        'whatsapp',
        'attention',
        'WhatsApp signed Ava out. Scan the code under WhatsApp below with your phone.',
      );
    case 'disconnected':
      return item('whatsapp', 'attention', 'Linked, but the line is down. Ava keeps trying.', {
        fix: 'restart_whatsapp',
        label: 'Reconnect WhatsApp',
      });
    case 'failed':
      // No fix button: a failed state may be one never linked, and linking is his second click under WhatsApp
      return item('whatsapp', 'attention', `${status.message ?? 'Not working.'} Restart it under WhatsApp below.`);
  }
}

export interface HealthSources {
  mirror(): ConnectionsMirror | null;
  vaults(): Promise<{ chosen: ObsidianVault | null }>;
  calendar(): Promise<{ access: CalendarAccess; lost?: boolean }>;
  model(): AssistantModel | null;
  checkModel(model: AssistantModel): Promise<{ answering: boolean; message: string }>;
  docker(): Promise<DockerState>;
  whatsapp(): WhatsAppStatus;
}

/** Every connection's state now; a source that throws reads as not answering, never as OK. */
export async function readHealth(sources: HealthSources): Promise<ConnectionHealth[]> {
  const mirror = sources.mirror();
  const model = sources.model();
  const [vaults, calendar, check, docker] = await Promise.all([
    sources.vaults().catch(() => null),
    sources.calendar().catch(() => ({ access: 'unavailable' as const })),
    model && isLocal(model.baseUrl)
      ? sources.checkModel(model).catch(() => ({ answering: false, message: 'It did not answer.' }))
      : Promise.resolve(null),
    sources
      .docker()
      .catch((): DockerState => ({ state: 'down', message: '', version: null, imageReady: false, runtime: null })),
  ]);
  let whatsapp: ConnectionHealth;
  try {
    whatsapp = whatsappHealth(sources.whatsapp());
  } catch {
    whatsapp = item('whatsapp', 'attention', 'Ava Brain could not read WhatsApp’s state.');
  }
  return [
    browserHealth(mirror),
    obsidianHealth(vaults, mirror),
    calendarHealth(calendar, mirror),
    localModelHealth(model, check),
    dockerHealth(docker),
    whatsapp,
  ];
}

// Kept per connection: when it last worked, how many checks in a row it has not, and the Inbox item it filed
interface Kept {
  okAt: number | null;
  down: number;
  filed: string | null;
}
type KeptAll = Partial<Record<ConnectionId, Kept>>;

export interface HealthInbox {
  /** Files (or brings back) the item for a connection that stopped working; its id. */
  dropped(id: ConnectionId, name: string, line: string, at: number): string;
  /** Closes the item: it works again, or he turned it off. */
  back(itemId: string, at: number): void;
}

export interface HealthWatchDeps {
  sources: HealthSources;
  inbox: HealthInbox;
  settings: { setting(key: string): string | null; setSetting(key: string, value: string | null): void };
  log: Logger;
  now: () => number;
}

/**
 * Checks every connection now and then, keeps when each last worked, and files an Inbox item when one that worked
 * has stopped for DOWN_CHECKS checks in a row (closed again once it works, or once he turns it off).
 */
export class ConnectionHealthWatch {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private last: { at: number; items: ConnectionHealth[] } | null = null;
  private running: Promise<ConnectionHealth[]> | null = null;

  constructor(private readonly deps: HealthWatchDeps) {}

  private kept(): KeptAll {
    const raw = this.deps.settings.setting(CONNECTION_HEALTH_SETTING);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as KeptAll) : {};
    } catch {
      return {};
    }
  }

  /** Checks every connection now (one check at a time: a second caller shares the running one). */
  check(): Promise<ConnectionHealth[]> {
    this.running ??= this.checkNow().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async checkNow(): Promise<ConnectionHealth[]> {
    const items = await readHealth(this.deps.sources);
    const at = this.deps.now();
    const kept = this.kept();
    for (const health of items) {
      const was = kept[health.id] ?? { okAt: null, down: 0, filed: null };
      const next: Kept = { ...was };
      if (health.state === 'ok') {
        next.okAt = at;
        next.down = 0;
      } else if (health.state === 'off') {
        next.down = 0;
      } else {
        next.down = was.down + 1;
      }
      if (next.filed && health.state !== 'attention') {
        this.deps.inbox.back(next.filed, at);
        next.filed = null;
      }
      // Only a connection that worked before is said to have stopped: one never set up is not a drop
      if (health.state === 'attention' && !next.filed && next.okAt !== null && next.down >= DOWN_CHECKS) {
        next.filed = this.deps.inbox.dropped(health.id, health.name, health.line, at);
        this.deps.log.warn('A connection stopped working', { connection: health.id });
      }
      kept[health.id] = next;
      health.okAt = next.okAt;
    }
    this.deps.settings.setSetting(CONNECTION_HEALTH_SETTING, JSON.stringify(kept));
    this.last = { at, items };
    return items;
  }

  latest(): { at: number; items: ConnectionHealth[] } | null {
    return this.last;
  }

  start(): void {
    this.stop();
    const generation = ++this.generation;
    const run = (wait: number) => {
      this.timer = setTimeout(() => {
        void this.check()
          .catch(error => this.deps.log.warn('The connection check failed', { error: (error as Error).message }))
          .finally(() => {
            if (generation === this.generation) run(HEALTH_EVERY_MS);
          });
      }, wait);
      this.timer.unref?.();
    };
    run(HEALTH_FIRST_MS);
  }

  stop(): void {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
