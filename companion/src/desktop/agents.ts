import { randomBytes } from 'node:crypto';
import {
  DESKTOP_ROUTES,
  desktopAgentCommandRequestSchema,
  desktopAgentsDoneRequestSchema,
  desktopAgentsPushRequestSchema,
} from '@protocol';
import type {
  DesktopAgentCommand,
  DesktopAgentCommandRequest,
  DesktopAgentResult,
  DesktopAgentsSnapshot,
  DesktopAgentsView,
} from '@protocol';
import type { z } from 'zod';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';

/**
 * The Agents screen of the desktop app (#38), passed through Ava Brain. The extension owns the agents: it sends the
 * newest picture of them, and takes his clicks from the window in the same call. In memory only: a restart forgets
 * the picture (the window shows "open your browser" until the next one) and any click not yet taken.
 */

// His clicks not taken yet; more than this and the oldest go (the browser has been closed a long time)
export const AGENT_COMMANDS_MAX = 20;
// A click the extension has not taken in this long is dropped: it would surprise him later
export const AGENT_COMMAND_MAX_AGE_MS = 10 * 60_000;
const RESULTS_KEPT = 30;
// The window counts as watching the Agents screen this long after it read it
export const AGENTS_WATCHED_MS = 15_000;

export class DesktopAgents {
  private snapshot: DesktopAgentsSnapshot | null = null;
  private at = 0;
  private commands: DesktopAgentCommand[] = [];
  private results: DesktopAgentResult[] = [];
  private viewedAt = 0;

  constructor(private readonly now: () => number = Date.now) {}

  private tidy(): void {
    const oldest = this.now() - AGENT_COMMAND_MAX_AGE_MS;
    const dropped = this.commands.filter(command => command.at < oldest);
    this.commands = this.commands.filter(command => command.at >= oldest);
    for (const command of dropped) {
      this.result({ id: command.id, ok: false, message: 'The browser did not take it in time. Try again.' });
    }
  }

  private result(result: DesktopAgentResult): void {
    this.results = [...this.results.filter(item => item.id !== result.id), result].slice(-RESULTS_KEPT);
  }

  /** The extension's picture of the agents; his clicks waiting, which stay until it says they are done. */
  push(snapshot: DesktopAgentsSnapshot): { commands: DesktopAgentCommand[]; watched: boolean } {
    this.tidy();
    this.snapshot = snapshot;
    this.at = this.now();
    const watched = this.viewedAt > 0 && this.now() - this.viewedAt < AGENTS_WATCHED_MS;
    return { commands: [...this.commands], watched };
  }

  /** How each click went, from the extension. */
  done(results: readonly DesktopAgentResult[]): void {
    const ids = new Set(results.map(result => result.id));
    this.commands = this.commands.filter(command => !ids.has(command.id));
    for (const result of results) this.result(result);
  }

  /** His click in the window. */
  command(request: Omit<DesktopAgentCommandRequest, 'requestId'>): string {
    this.tidy();
    const id = `ac_${randomBytes(9).toString('base64url')}`;
    this.commands.push({ ...request, id, at: this.now() });
    while (this.commands.length > AGENT_COMMANDS_MAX) {
      const oldest = this.commands.shift()!;
      this.result({ id: oldest.id, ok: false, message: 'Too many clicks waiting for the browser. Try again.' });
    }
    return id;
  }

  view(): Omit<DesktopAgentsView, 'ok'> {
    this.tidy();
    this.viewedAt = this.now();
    return {
      snapshot: this.snapshot,
      at: this.at,
      pending: this.commands.map(command => command.id),
      results: [...this.results],
    };
  }
}

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

/** The window's two routes (auth 'desktop') and the extension's two (auth 'api'). */
export function desktopAgentRoutes(deps: { agents: DesktopAgents }): Route[] {
  const { agents } = deps;
  return [
    {
      method: 'POST',
      path: DESKTOP_ROUTES.agents,
      name: 'desktop.agents',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        return json({ ok: true, ...agents.view() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.agentsCommand,
      name: 'desktop.agentsCommand',
      auth: 'desktop',
      rate: 'desktop',
      dedupe: true,
      async handler({ body }) {
        const { requestId: _requestId, ...request } = parse(desktopAgentCommandRequestSchema, body);
        return json({ ok: true, id: agents.command(request) });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.agentsPush,
      name: 'desktop.agentsPush',
      auth: 'api',
      rate: 'desktop',
      maxBodyBytes: 800_000,
      async handler({ body }) {
        return json({ ok: true, ...agents.push(parse(desktopAgentsPushRequestSchema, body).snapshot) });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_ROUTES.agentsDone,
      name: 'desktop.agentsDone',
      auth: 'api',
      rate: 'desktop',
      async handler({ body }) {
        agents.done(parse(desktopAgentsDoneRequestSchema, body).results);
        return json({ ok: true });
      },
    },
  ];
}
