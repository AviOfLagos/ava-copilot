import type { AgentProfile } from '@extension/storage';
import { BRAIN_AGENTS_HOLD_MS, BRAIN_AGENTS_MAX } from '@src/shared/lib/protocol/companion';
import type { BrainAgent } from '@src/shared/lib/protocol/companion';

/**
 * Agents run from Ava Brain (docs/desktop-app.md §7, D7c). The extension is still where agents are made and changed;
 * it sends Ava Brain its created agents, and Ava Brain runs their schedules on its own clock, so they run with Chrome
 * quit. A schedule Ava Brain holds is left to it while Ava Brain keeps answering; when it has not answered for
 * BRAIN_AGENTS_HOLD_MS (closed, or no model set), the extension runs that schedule itself again, as before.
 * Pages, Inbox items, topics and meetings still wake agents here: those happen in the browser.
 */

// Sent again at least this often, and at once when an agent changed
export const BRAIN_AGENTS_SYNC_MS = 60_000;

export interface BrainHeld {
  ids: string[];
  at: number;
  // Schedule times Ava Brain ran lately
  ran?: { agentId: string; dueAt: number }[];
}

export const DEFAULT_BRAIN_HELD: BrainHeld = { ids: [], at: 0, ran: [] };

/** The agents Ava Brain is sent: created ones that run in the browser, as Ava Brain needs them. */
export function toBrainAgents(agents: readonly AgentProfile[]): BrainAgent[] {
  return agents
    .filter(agent => agent.status !== 'draft' && agent.executor === 'browser')
    .slice(0, BRAIN_AGENTS_MAX)
    .map(agent => ({
      id: agent.id.slice(0, 100),
      name: (agent.name || 'Agent').slice(0, 60),
      avatar: (agent.avatar ?? '').slice(0, 8),
      instructions: agent.instructions.slice(0, 8000),
      charter: agent.charter ? agent.charter.slice(0, 200) : null,
      // Paused by him or by itself: Ava Brain does not run it either
      enabled: agent.enabled && !agent.pausedReason,
      schedules: agent.triggers
        .flatMap(trigger => (trigger.type === 'schedule' ? [{ cron: trigger.cron, timezone: trigger.timezone }] : []))
        .filter(schedule => schedule.cron.length <= 100)
        .slice(0, 10),
      maxStepsPerRun: Math.min(100, Math.max(1, Math.round(agent.budget.maxStepsPerRun || 1))),
      runsPerDay: Math.min(500, Math.max(0, Math.round(agent.budget.runsPerDay ?? 0))),
      updatedAt: agent.updatedAt,
    }));
}

/** Whether Ava Brain holds this agent's schedules now: it said so, lately. */
export function heldByBrain(held: BrainHeld, agentId: string, now: number): boolean {
  return now - held.at < BRAIN_AGENTS_HOLD_MS && held.ids.includes(agentId);
}

export interface BrainAgentsSyncDeps {
  agents: () => Promise<AgentProfile[]>;
  sync: (agents: BrainAgent[]) => Promise<{ held: string[]; ran?: { agentId: string; dueAt: number }[] }>;
  getHeld: () => Promise<BrainHeld>;
  setHeld: (held: BrainHeld) => Promise<unknown>;
  now: () => number;
}

export class BrainAgentsSync {
  private sentKey = '';
  private sentAt = 0;

  constructor(private readonly deps: BrainAgentsSyncDeps) {}

  /** Sends the agents when they changed or a minute went by (`force`: now). Throws when Ava Brain did not answer. */
  async tick(force = false): Promise<void> {
    const agents = toBrainAgents(await this.deps.agents());
    const key = JSON.stringify(agents);
    const now = this.deps.now();
    if (!force && key === this.sentKey && now - this.sentAt < BRAIN_AGENTS_SYNC_MS) return;
    const reply = await this.deps.sync(agents);
    this.sentKey = key;
    this.sentAt = now;
    await this.deps.setHeld({ ids: reply.held, at: now, ran: reply.ran ?? [] });
  }

  /**
   * Whether a schedule firing here is Ava Brain's: asked fresh first (Chrome may just have started, or the model was
   * removed a moment ago). Ava Brain holds it, or already ran that time: yes. Ava Brain not answering: its last word,
   * while it is recent; after that the extension runs it.
   */
  async holds(agentId: string, dueAt?: number): Promise<boolean> {
    await this.tick(true).catch(() => undefined);
    const held = await this.deps.getHeld();
    if (dueAt !== undefined && (held.ran ?? []).some(item => item.agentId === agentId && item.dueAt === dueAt)) {
      return true;
    }
    return heldByBrain(held, agentId, this.deps.now());
  }
}
