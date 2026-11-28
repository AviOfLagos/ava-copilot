import type {
  AgentProfile,
  AgentProfileFields,
  AgentTrigger,
  JobRecord,
  KnowledgeItem,
  RunRecord,
} from '@extension/storage';
import {
  DESKTOP_AGENTS_MAX,
  type DesktopAgent,
  type DesktopAgentCommand,
  type DesktopAgentResult,
  type DesktopAgentsSnapshot,
} from '@src/shared/lib/protocol/companion';
import { fieldsOf, isDraftAgent, ownershipClash } from '../agents/profile';
import { itemScope } from '../kb/scope';

/**
 * The Agents screen of the desktop app (#38), in the background: a picture of the agents for the window, sent through
 * Ava Brain every few seconds, and his clicks from the window run here with the same service calls as the panel's
 * buttons. Everything comes in as deps, so it is tested without Chrome or Ava Brain.
 */

export interface AgentsSnapshotInput {
  agents: readonly AgentProfile[];
  // Runs still open (queued, running, waiting for him), and each agent's newest run
  openRuns: readonly RunRecord[];
  lastRuns: ReadonlyMap<string, RunRecord>;
  jobs: readonly JobRecord[];
  // What a run waiting for him needs ("needs you to sign in on x.com"), by run id
  waits: ReadonlyMap<string, string>;
  kbItems: readonly KnowledgeItem[];
  // How many team items there are (kbItems may hold only the newest of them); counted from kbItems when absent
  teamCount?: number;
  workspaces: ReadonlyMap<string, string>;
  personalities: ReadonlyMap<string, { name: string; icon: string }>;
  spentToday: ReadonlyMap<string, number>;
}

const OPEN = new Set(['queued', 'running', 'waiting_user']);
// How often the picture goes to Ava Brain when nobody is looking at it
export const IDLE_PUSH_MS = 20_000;
// And while the window watches it
export const WATCHED_PUSH_MS = 4000;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function wakesOn(trigger: AgentTrigger | undefined): string {
  if (!trigger) return 'only when asked';
  switch (trigger.type) {
    case 'schedule':
      return `on a schedule (${trigger.cron})`;
    case 'tab':
      return `when you open ${trigger.urlPattern}`;
    case 'inbox':
      return trigger.source ? `on a new Inbox item from ${trigger.source}` : 'on a new Inbox item';
    case 'topic':
      return `when another agent posts "${trigger.topic}"`;
    case 'meeting_ended':
      return 'when a meeting you took notes of ends';
    case 'manual':
      return 'only when asked';
  }
}

const lead = (agent: AgentProfile) => agent.template === 'growth_lead' || /\blead\b/i.test(agent.name);

const newestTitles = (items: readonly KnowledgeItem[]) =>
  [...items]
    .sort((a, b) => b.sourceDate - a.sourceDate)
    .slice(0, 5)
    .map(item => cut(item.title || 'Untitled', 200));

/** The picture the window shows. Plain code, no model. */
export function buildAgentsSnapshot(input: AgentsSnapshotInput): DesktopAgentsSnapshot {
  const agents = [...input.agents].sort((a, b) => a.name.localeCompare(b.name)).slice(0, DESKTOP_AGENTS_MAX);
  const shown: DesktopAgent[] = agents.map(agent => {
    // A draft, or a change waiting, shows the profile it would become
    const fields: AgentProfileFields = agent.draft ? agent.draft.profile : fieldsOf(agent);
    const open = input.openRuns.find(run => run.agentId === agent.id && OPEN.has(run.status));
    const state = isDraftAgent(agent)
      ? 'draft'
      : open?.status === 'waiting_user'
        ? 'waiting'
        : open
          ? 'running'
          : agent.enabled
            ? 'idle'
            : 'paused';
    const times = input.jobs
      .filter(job => job.key.startsWith(`agent:${agent.id}:`) && job.status === 'scheduled')
      .map(job => job.runAt);
    const last = input.lastRuns.get(agent.id);
    const changeWaiting = Boolean(agent.draft) && !isDraftAgent(agent);
    const waiting =
      state === 'waiting'
        ? (input.waits.get(open!.id) ?? 'waits for your click')
        : state === 'draft'
          ? 'a new agent to keep or discard'
          : changeWaiting
            ? 'a change to apply'
            : null;
    // A clash only matters for what would switch on: a draft, or a paused agent he may resume
    const clash = state === 'draft' || state === 'paused' ? ownershipClash(fields, agent.id, input.agents) : null;
    const personality = fields.personalityId ? (input.personalities.get(fields.personalityId) ?? null) : null;
    const voice = Object.entries(fields.voices ?? {})
      .filter(([, name]) => name)
      .map(([slot, name]) => `${slot}: ${name}`)
      .join(', ');
    const own = input.kbItems.filter(item => item.agentId === agent.id && itemScope(item) === 'private');
    return {
      id: agent.id,
      name: cut(fields.name, 60),
      avatar: cut(fields.avatar || '🤖', 8),
      state,
      pausedReason: state === 'paused' && agent.pausedReason ? cut(agent.pausedReason, 200) : null,
      charter: fields.charter ? cut(fields.charter, 200) : null,
      owns: (fields.owns ?? []).slice(0, 6).map(area => cut(area, 40)),
      workspace: fields.workspaceId ? cut(input.workspaces.get(fields.workspaceId) ?? 'a workspace', 80) : null,
      lead: lead(agent),
      instructions: cut(fields.instructions, 4000),
      nextRunAt: agent.enabled && times.length ? Math.min(...times) : null,
      wakesOn: cut(wakesOn(fields.triggers.find(trigger => trigger.type !== 'manual') ?? fields.triggers[0]), 200),
      lastRun: last
        ? {
            at: last.endedAt ?? last.startedAt,
            status: last.status,
            costUsd: last.costUsd,
            error: last.error ? cut(last.error.message, 300) : null,
          }
        : null,
      waiting,
      changeWaiting,
      request: agent.draft?.request ? cut(agent.draft.request, 2000) : null,
      draftAt: agent.draft?.createdAt ?? null,
      clash: clash ? { area: cut(clash.area, 40), ownerId: clash.owner.id, owner: cut(clash.owner.name, 60) } : null,
      personality: personality ? { name: cut(personality.name, 40), icon: cut(personality.icon, 8) } : null,
      voice: voice ? cut(voice, 200) : null,
      memory: { count: own.length, recent: newestTitles(own) },
      publishes: fields.publishes.slice(0, 10).map(topic => cut(topic, 64)),
      subscribes: fields.subscribes.slice(0, 10).map(topic => cut(topic, 64)),
      spentTodayUsd: input.spentToday.get(agent.id) ?? 0,
    };
  });
  const team = input.kbItems.filter(item => itemScope(item) === 'team');
  return fitted({ agents: shown, teamMemory: { count: input.teamCount ?? team.length, recent: newestTitles(team) } });
}

// Ava Brain takes 800 KB at most; past this the longest texts are shortened, so one big team never stops the screen
export const SNAPSHOT_BUDGET_BYTES = 600_000;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

function fitted(snapshot: DesktopAgentsSnapshot): DesktopAgentsSnapshot {
  if (bytes(snapshot) <= SNAPSHOT_BUDGET_BYTES) return snapshot;
  const short = {
    ...snapshot,
    agents: snapshot.agents.map(agent => ({
      ...agent,
      instructions: cut(agent.instructions, 600),
      request: agent.request ? cut(agent.request, 300) : null,
    })),
  };
  if (bytes(short) <= SNAPSHOT_BUDGET_BYTES) return short;
  return {
    ...short,
    agents: short.agents.map(agent => ({ ...agent, instructions: cut(agent.instructions, 120), request: null })),
  };
}

/** The service calls his clicks map to: the same ones the panel's buttons make. */
export interface AgentClicks {
  setEnabled: (id: string, enabled: boolean) => Promise<unknown>;
  run: (id: string) => Promise<unknown>;
  confirm: (id: string) => Promise<unknown>;
  discard: (id: string) => Promise<unknown>;
  update: (id: string, fields: Partial<AgentProfileFields>) => Promise<unknown>;
  // A draft changes as a draft (the service refuses a hand edit on one)
  saveDraft: (args: { agentId: string; profile: AgentProfileFields; request: string }) => Promise<unknown>;
  get: (id: string) => Promise<AgentProfile | undefined>;
}

/** One click from the window. Errors come back as his sentence, never thrown. */
export async function runAgentClick(clicks: AgentClicks, command: DesktopAgentCommand): Promise<DesktopAgentResult> {
  const done = (message: string | null = null): DesktopAgentResult => ({ id: command.id, ok: true, message });
  try {
    switch (command.kind) {
      case 'pause':
        await clicks.setEnabled(command.agentId, false);
        return done();
      case 'resume':
        await clicks.setEnabled(command.agentId, true);
        return done();
      case 'run':
        await clicks.run(command.agentId);
        return done('Started. It works in its own window.');
      case 'confirm': {
        // The draft he saw, not one Ava changed since
        const agent = await clicks.get(command.agentId);
        if (!agent?.draft) throw new Error('There is no draft to keep any more.');
        if (command.draftAt !== undefined && agent.draft.createdAt !== command.draftAt) {
          throw new Error('The draft changed since you looked. Check it again, then keep it.');
        }
        await clicks.confirm(command.agentId);
        return done();
      }
      case 'discard':
        await clicks.discard(command.agentId);
        return done();
      case 'drop_area': {
        const agent = await clicks.get(command.agentId);
        if (!agent || !command.area) throw new Error('That agent is gone.');
        const key = command.area.trim().toLowerCase();
        if (agent.draft) {
          // A draft's (or a waiting change's) areas live in its draft: it stays a draft, minus the area
          const owns = (agent.draft.profile.owns ?? []).filter(area => area.trim().toLowerCase() !== key);
          await clicks.saveDraft({
            agentId: agent.id,
            profile: { ...agent.draft.profile, owns },
            request: agent.draft.request,
          });
          if (!isDraftAgent(agent)) {
            await clicks.update(command.agentId, {
              owns: (agent.owns ?? []).filter(area => area.trim().toLowerCase() !== key),
            });
          }
          return done();
        }
        await clicks.update(command.agentId, {
          owns: (agent.owns ?? []).filter(area => area.trim().toLowerCase() !== key),
        });
        return done();
      }
      case 'edit': {
        if (!command.fields || Object.keys(command.fields).length === 0) throw new Error('Nothing changed.');
        const agent = await clicks.get(command.agentId);
        if (!agent) throw new Error('That agent is gone.');
        if (isDraftAgent(agent) && agent.draft) {
          await clicks.saveDraft({
            agentId: agent.id,
            profile: { ...agent.draft.profile, ...command.fields },
            request: agent.draft.request,
          });
          return done();
        }
        await clicks.update(command.agentId, command.fields);
        return done();
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { id: command.id, ok: false, message: cut(message.replace(/[\p{Cc}\p{Cf}]/gu, ' '), 300) };
  }
}

export interface AgentsRelayDeps {
  snapshot: () => Promise<DesktopAgentsSnapshot>;
  push: (snapshot: DesktopAgentsSnapshot) => Promise<{ commands: DesktopAgentCommand[]; watched: boolean }>;
  now: () => number;
  done: (results: DesktopAgentResult[]) => Promise<void>;
  clicks: AgentClicks;
}

/** Sends the picture and runs his clicks; one at a time, and a click is run once even when Ava Brain hands it twice. */
export class AgentsRelay {
  private running: Promise<void> | null = null;
  private readonly ran = new Map<string, DesktopAgentResult>();
  private sentAt = Number.NEGATIVE_INFINITY;
  private watched = true;

  constructor(private readonly deps: AgentsRelayDeps) {}

  /** Every 4 seconds while the window watches the Agents screen, every 20 seconds otherwise (a failed push waits that long too). */
  tick(): Promise<void> {
    const since = this.deps.now() - this.sentAt;
    if (since < (this.watched ? WATCHED_PUSH_MS : IDLE_PUSH_MS)) return Promise.resolve();
    this.running ??= this.once().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async once(): Promise<void> {
    // Set first: a push that fails (Ava Brain closed, refused) waits the idle time too, never every tick
    this.sentAt = this.deps.now();
    this.watched = false;
    const reply = await this.deps.push(await this.deps.snapshot());
    this.watched = reply.watched;
    const commands = reply.commands;
    if (!commands.length) return;
    const results: DesktopAgentResult[] = [];
    for (const command of commands) {
      const result = this.ran.get(command.id) ?? (await runAgentClick(this.deps.clicks, command));
      this.ran.set(command.id, result);
      results.push(result);
    }
    while (this.ran.size > 100) this.ran.delete(this.ran.keys().next().value!);
    await this.deps.done(results);
    // The window sees the change at once rather than on the next tick
    await this.deps.push(await this.deps.snapshot());
  }
}
