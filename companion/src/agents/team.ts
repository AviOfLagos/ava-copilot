import {
  DESKTOP_AGENT_DM_ROUTES,
  agentDmReadRequestSchema,
  agentDmSendRequestSchema,
  agentDmThreadRequestSchema,
} from '@protocol';
import type { AgentDmFrom, AgentDmMessage, AgentDmThread, BrainAgent } from '@protocol';
import { fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { AgentDmStore } from './dms';
import type { AgentRunner } from './runner';
import type { AgentStore } from './store';

/**
 * The team as Ava and the window reach it (#47): each agent's DM thread, a message to an agent (his, or Ava passing
 * his words on), and the agents Ava may hand work to. Plain code over the runner and the stores.
 */

export interface TeamMember {
  id: string;
  name: string;
  charter: string | null;
  enabled: boolean;
}

/** What Ava's turns use: who is on the team, and a message to one of them. */
export interface TeamForAva {
  members(): TeamMember[];
  message(agentId: string, text: string, from: Exclude<AgentDmFrom, 'agent'>): AgentDmMessage;
}

export class Team implements TeamForAva {
  constructor(
    private readonly deps: { store: AgentStore; dms: AgentDmStore; runner: AgentRunner; now?: () => number },
  ) {}

  members(): TeamMember[] {
    return this.deps.store
      .list()
      .map(agent => ({ id: agent.id, name: agent.name, charter: agent.charter, enabled: agent.enabled }));
  }

  message(agentId: string, text: string, from: Exclude<AgentDmFrom, 'agent'>): AgentDmMessage {
    return this.deps.runner.message(agentId, text, from);
  }

  threads(): AgentDmThread[] {
    const threads = this.deps.store.list().map(agent => this.thread(agent));
    // Newest conversation first; agents never written to after, by name
    return threads.sort(
      (a, b) =>
        (b.last?.at ?? 0) - (a.last?.at ?? 0) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
  }

  read(agentId: string): { thread: AgentDmThread; messages: AgentDmMessage[] } {
    const agent = this.deps.store.get(agentId);
    if (!agent) fail('not_found', 'This agent is not in Ava Brain any more.');
    return { thread: this.thread(agent), messages: this.deps.dms.list(agentId) };
  }

  markRead(agentId: string): void {
    this.deps.dms.markRead(agentId, (this.deps.now ?? Date.now)());
  }

  private thread(agent: BrainAgent): AgentDmThread {
    const { runner, dms } = this.deps;
    return {
      agentId: agent.id,
      name: agent.name,
      avatar: agent.avatar,
      state: runner.isRunning(agent.id)
        ? 'working'
        : runner.isWaiting(agent.id)
          ? 'waiting'
          : agent.enabled
            ? 'idle'
            : 'paused',
      last: dms.last(agent.id),
      unread: dms.unread(agent.id),
    };
  }
}

/** The window's Inbox: the threads, one thread, his message, and marking one read. */
export function teamRoutes(team: Team): Route[] {
  return [
    {
      method: 'POST',
      path: DESKTOP_AGENT_DM_ROUTES.threads,
      name: 'desktop.agentDms',
      auth: 'desktop',
      rate: 'desktop',
      async handler() {
        return json({ threads: team.threads() });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_AGENT_DM_ROUTES.thread,
      name: 'desktop.agentDm',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = agentDmThreadRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        return json(team.read(parsed.data.agentId));
      },
    },
    {
      method: 'POST',
      path: DESKTOP_AGENT_DM_ROUTES.send,
      name: 'desktop.agentDmSend',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = agentDmSendRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'Write a message first (up to 4,000 characters).');
        const message = team.message(parsed.data.agentId, parsed.data.text, 'avi');
        return json({ ok: true, message });
      },
    },
    {
      method: 'POST',
      path: DESKTOP_AGENT_DM_ROUTES.read,
      name: 'desktop.agentDmRead',
      auth: 'desktop',
      rate: 'desktop',
      async handler({ body }) {
        const parsed = agentDmReadRequestSchema.safeParse(body);
        if (!parsed.success) fail('invalid', 'The request is not valid.');
        team.markRead(parsed.data.agentId);
        return json({ ok: true });
      },
    },
  ];
}
