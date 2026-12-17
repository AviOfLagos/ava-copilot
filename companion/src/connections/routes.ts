import {
  CONNECTIONS_ROUTES,
  connectionsPushRequestSchema,
  DESKTOP_CONNECTIONS_ROUTES,
  desktopConnectionsChangeRequestSchema,
  desktopConnectionFixRequestSchema,
  desktopConnectionsHealthRequestSchema,
  desktopWhatsAppRequestSchema,
  widensAccess,
} from '@protocol';
import type { ConnectionFix } from '@protocol';
import type { ConnectionsChange, ConnectionsMirror } from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { MacCalendarReader } from '../calendar/macos';
import type { ObsidianVaults } from '../obsidian/vault';
import type { WhatsAppService } from '../whatsapp/service';
import type { ConnectionsStore } from './store';
import type { ConnectionHealthWatch } from './health';

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

/** A connector's address he may add from the app: https (or http on this Mac), with no name or password in it. */
export function connectorUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'That is not a web address.';
  }
  if (url.username || url.password) return 'Leave the name and password out of the address: sign in after adding it.';
  // A key in the address would wait in Ava Brain until the browser takes it: such a server is added in the browser
  if (url.search || url.hash) return 'An address with ? or # in it may carry a key: add this server in the browser.';
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && LOOPBACK.includes(url.hostname)) return null;
  return 'A connector’s address starts with https:// (or http://localhost for one on this Mac).';
}

/**
 * Checks his change against what the browser last sent and what Ava Brain knows, and says whether it widens access.
 * Throws a plain sentence for one that names something no longer there.
 */
async function check(
  change: ConnectionsChange,
  mirror: ConnectionsMirror | null,
  deps: { vaults: Pick<ObsidianVaults, 'list'>; calendar: Pick<MacCalendarReader, 'status'> },
): Promise<boolean> {
  const connectorOf = (id: string) => {
    const found = mirror?.connectors.find(item => item.id === id);
    if (!found) fail('not_found', 'The browser has no such connector. Open your browser so the list is current.');
    return found;
  };
  switch (change.kind) {
    case 'connector-add': {
      const problem = connectorUrlProblem(change.url);
      if (problem) fail('invalid', problem);
      return widensAccess(change);
    }
    case 'connector-enabled':
    case 'connector-remove':
      connectorOf(change.id);
      return widensAccess(change);
    case 'tool-policy': {
      const tool = connectorOf(change.id).tools.find(item => item.tool === change.tool);
      if (!tool || tool.state === 'missing') fail('not_found', 'The connector no longer offers that tool.');
      // An approval covers only the version he looked at
      if (tool.hash !== change.hash)
        fail('invalid', `${change.tool} changed while you were looking at it. Look again.`);
      return widensAccess(change, tool.policy);
    }
    case 'obsidian': {
      if (change.vault) {
        const vault = change.vault;
        const { vaults, chosen } = await deps.vaults.list();
        const known = [...vaults, ...(chosen ? [chosen] : [])].find(
          item => item.path === vault.path && item.id === vault.id,
        );
        if (!known?.usable) fail('not_found', 'That vault is not on this Mac any more. Look at the list again.');
      }
      return widensAccess(change);
    }
    case 'calendar': {
      if (change.macCalendarIds) {
        const ids = new Set((await deps.calendar.status()).calendars.map(item => item.id));
        if (change.macCalendarIds.some(id => !ids.has(id))) {
          fail('not_found', 'A calendar is not on this Mac any more. Look at the list again.');
        }
      }
      return widensAccess(change);
    }
  }
}

/**
 * Connections in the Ava app (docs/desktop-port.md §3, connections). The paired extension sends its connectors and its
 * calendar and vault choices, and takes his changes (auth 'api'). The window reads all of it with what runs here (the
 * vaults, the Mac's Calendar, WhatsApp) and makes changes (auth 'desktop'). Anything that widens access needs his
 * second click (`confirmed`): his click in the window is the approval, never a model's.
 */
export function connectionsRoutes(deps: {
  store: ConnectionsStore;
  vaults: Pick<ObsidianVaults, 'list'>;
  calendar: Pick<MacCalendarReader, 'status' | 'request'>;
  whatsapp: Pick<WhatsAppService, 'status' | 'link' | 'unlink' | 'restart'>;
  brain: { version: string; startedAt: number };
  now: () => number;
  // Connection health (#12): each one's state, and the one fix Ava Brain does on his click
  health?: Pick<ConnectionHealthWatch, 'check' | 'latest'>;
  fix?: (fix: ConnectionFix) => Promise<void>;
}): Route[] {
  const calendarStatus = async () => {
    const read = await deps.calendar.status();
    return { access: read.access, calendars: read.calendars, message: read.message, lost: read.lost === true };
  };
  return [
    {
      method: 'POST',
      path: CONNECTIONS_ROUTES.push,
      name: 'connections.push',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 600_000,
      async handler({ body }) {
        const request = parse(connectionsPushRequestSchema, body);
        if (request.mirror) deps.store.putMirror(request.mirror, deps.now());
        deps.store.ack(request.ack);
        if (request.failed.length) deps.store.fail(request.failed, deps.now());
        return json({ ok: true, changes: deps.store.pending() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CONNECTIONS_ROUTES.read,
      name: 'desktop.connections',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        const kept = deps.store.mirror();
        const [vaults, calendar] = await Promise.all([
          deps.vaults.list().catch(() => ({ vaults: [], chosen: null })),
          calendarStatus().catch(() => ({
            access: 'unavailable' as const,
            calendars: [],
            message: 'Ava Brain could not read the Calendar’s state.',
            lost: false,
          })),
        ]);
        return json({
          ok: true,
          mirror: kept?.mirror ?? null,
          receivedAt: kept?.receivedAt ?? null,
          pending: deps.store.pending(),
          failed: deps.store.failed(),
          brain: deps.brain,
          vaults,
          calendar,
          whatsapp: deps.whatsapp.status(),
        });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CONNECTIONS_ROUTES.change,
      name: 'desktop.connections.change',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const request = parse(desktopConnectionsChangeRequestSchema, body);
        // Judged as it will wait: a calendar or vault change merges into one still waiting, and the merge may carry an
        // earlier widening the browser has made and he has since undone there
        const merged = deps.store.merged(request.change);
        const widens = await check(merged, deps.store.mirror()?.mirror ?? null, deps);
        if (widens && !request.confirmed) {
          fail('forbidden', 'This gives Ava more access: confirm it with a second click.');
        }
        const queued = deps.store.queue(merged, deps.now());
        return json({ ok: true, id: queued.id });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CONNECTIONS_ROUTES.calendar,
      name: 'desktop.connections.calendar',
      auth: 'desktop',
      rate: 'run',
      async handler() {
        // macOS shows its own Calendars prompt once: what he allows there is the access
        await deps.calendar.request();
        return json({ ok: true, calendar: await calendarStatus() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CONNECTIONS_ROUTES.health,
      name: 'desktop.connections.health',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const request = parse(desktopConnectionsHealthRequestSchema, body ?? {});
        if (!deps.health) fail('unavailable', 'This Ava Brain does not check its connections yet.');
        const kept = deps.health.latest();
        if (kept && !request.fresh) return json({ ok: true, checkedAt: kept.at, items: kept.items });
        const items = await deps.health.check();
        return json({ ok: true, checkedAt: deps.health.latest()?.at ?? deps.now(), items });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CONNECTIONS_ROUTES.fix,
      name: 'desktop.connections.fix',
      auth: 'desktop',
      rate: 'run',
      async handler({ body }) {
        const request = parse(desktopConnectionFixRequestSchema, body);
        if (!deps.health || !deps.fix) fail('unavailable', 'This Ava Brain does not check its connections yet.');
        // Each fix only restores what he set up before: a calendar prompt, an app, Docker, the WhatsApp line he linked
        await deps.fix(request.fix);
        const items = await deps.health.check();
        return json({ ok: true, checkedAt: deps.health.latest()?.at ?? deps.now(), items });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_CONNECTIONS_ROUTES.whatsapp,
      name: 'desktop.connections.whatsapp',
      auth: 'desktop',
      rate: 'run',
      async handler({ body }) {
        const request = parse(desktopWhatsAppRequestSchema, body);
        // Restarting a WhatsApp that is not linked starts linking (WhatsAppService.restart)
        const linking =
          request.action === 'link' ||
          (request.action === 'restart' && !['linked', 'disconnected'].includes(deps.whatsapp.status().state));
        if (linking && !request.confirmed) {
          fail('forbidden', 'Linking lets Ava write to you on WhatsApp: confirm it with a second click.');
        }
        const status =
          request.action === 'link'
            ? await deps.whatsapp.link()
            : request.action === 'unlink'
              ? await deps.whatsapp.unlink()
              : await deps.whatsapp.restart();
        return json({ ok: true, status });
      },
    },
  ];
}
