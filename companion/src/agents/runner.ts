import { Cron } from 'croner';
import type { BrainAgent } from '@protocol';
import { BRAIN_AGENTS_HOLD_MS } from '@protocol';
import { fail } from '../errors';
import type { Logger } from '../log';
import type { AgentTurn } from '../assistant/loop';
import type { AgentStore } from './store';
import type { AgentDmStore } from './dms';
import { dmContext } from './dms';
import type { AgentDmFrom, AgentDmMessage } from '@protocol';

/**
 * Agents' schedules on Ava Brain's clock (docs/desktop-app.md §7, D7c), so a scheduled agent runs with Chrome quit.
 * Each run is one turn of Ava's own loop with the agent's instructions (`Assistant.runAgent`); a page goes through
 * the browser capability, which says plainly when Chrome is not open. Checked every 30 s against a kept next time;
 * a time missed by more than two hours (the Mac slept) is skipped, not run late, as the extension's routines do.
 * One run per agent at a time, two at once in all; more wait their turn.
 */

export const AGENT_TICK_MS = 30_000;
export const AGENT_CATCH_UP_MS = 2 * 60 * 60_000;
export const AGENT_CONCURRENCY = 2;
const QUEUE_MAX = 20;

export interface AgentRunnerDeps {
  store: AgentStore;
  // Each agent's DM (#47): given, a message there runs the agent, and every answer is posted there
  dms?: AgentDmStore;
  assistant: { ready(): boolean; runAgent(turn: AgentTurn): Promise<string> };
  // A failed run in plain words (never a provider's raw message)
  plainError: (error: unknown) => string;
  log: Logger;
  now?: () => number;
  timeZone?: string;
}

interface Waiting {
  agentId: string;
  occasion: string;
  dueAt: number | null;
  // A message in its DM waits for an answer: the run reads the DM and answers there
  dm?: boolean;
}

export class AgentRunner {
  private readonly now: () => number;
  private readonly timeZone: string;
  private readonly running = new Map<string, AbortController>();
  private readonly waiting: Waiting[] = [];
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  // Runs going, for tests and stop()
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly deps: AgentRunnerDeps) {
    this.now = deps.now ?? Date.now;
    this.timeZone = deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  start(): void {
    const now = this.now();
    this.deps.store.endInterrupted(now);
    // Times missed while Ava Brain was stopped: the extension left them to it until its hold ran out
    // (BRAIN_AGENTS_HOLD_MS after the last sync), and ran the later ones itself. Only the first are run here.
    const heldUntil = this.deps.store.lastSyncAt() + BRAIN_AGENTS_HOLD_MS;
    for (const agent of this.deps.store.list()) {
      agent.schedules.forEach((schedule, idx) => {
        const kept = this.deps.store.next(agent.id, idx);
        if (
          kept &&
          kept.cron === schedule.cron &&
          kept.nextAt !== null &&
          kept.nextAt <= now &&
          kept.nextAt < heldUntil
        )
          return;
        this.deps.store.setNext(agent.id, idx, schedule.cron, this.nextAfter(schedule, now));
      });
    }
    this.timer = setInterval(() => this.tick(), AGENT_TICK_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // A message still waiting for an answer says so in its DM, rather than going quiet
    for (const item of this.waiting.splice(0)) {
      if (item.dm)
        this.deps.dms?.add(
          item.agentId,
          'agent',
          'I could not answer: Ava Brain stopped. Write again.',
          this.now(),
          true,
        );
    }
    for (const controller of this.running.values()) controller.abort();
    await Promise.allSettled([...this.inFlight]);
  }

  /** Agents running now (#434). */
  workingCount(): number {
    return this.running.size;
  }

  /** The extension's agents as they are now; the ids whose schedules run here from now on. */
  sync(agents: readonly BrainAgent[]): { held: string[]; ran: { agentId: string; dueAt: number }[] } {
    if (this.stopped) fail('unavailable', 'Ava Brain is stopping.');
    this.deps.store.replace(agents, this.now());
    for (const agent of agents) this.deps.store.trimNext(agent.id, agent.schedules.length);
    this.tick();
    return { held: this.held(), ran: this.deps.store.ranSince(this.now() - AGENT_CATCH_UP_MS - BRAIN_AGENTS_HOLD_MS) };
  }

  /** Agents whose schedules Ava Brain runs: switched on, with a schedule that reads, once it has a model. */
  held(): string[] {
    if (!this.deps.assistant.ready()) return [];
    return this.deps.store
      .list()
      .filter(agent => agent.enabled && agent.schedules.some(schedule => this.nextAfter(schedule, this.now()) !== null))
      .map(agent => agent.id);
  }

  /** The next time any of its schedules fires, or null. */
  nextRunAt(agentId: string): number | null {
    const agent = this.deps.store.get(agentId);
    if (!agent?.enabled) return null;
    const times = agent.schedules
      .map((schedule, idx) => {
        const kept = this.deps.store.next(agentId, idx);
        return kept && kept.cron === schedule.cron ? kept.nextAt : this.nextAfter(schedule, this.now());
      })
      .filter((at): at is number => at !== null);
    return times.length ? Math.min(...times) : null;
  }

  isRunning(agentId: string): boolean {
    return this.running.has(agentId);
  }

  /** His click: run it now, here. Throws, in plain words, when it cannot. */
  runNow(agentId: string): void {
    if (this.stopped) fail('unavailable', 'Ava Brain is stopping.');
    const agent = this.deps.store.get(agentId);
    if (!agent) fail('not_found', 'Ava Brain does not have this agent yet. Open your browser once so it is sent over.');
    if (!this.deps.assistant.ready()) fail('invalid', 'Set Ava’s model in the app’s Settings first.');
    if (this.running.has(agentId)) fail('invalid', `"${agent.name}" is running already.`);
    if (!this.enqueue({ agentId, occasion: 'Avi asked for a run now', dueAt: null })) {
      fail('invalid', `"${agent.name}" is waiting to run already, or too many runs are waiting. Try again soon.`);
    }
  }

  /**
   * A message in an agent's DM, from him or from Ava passing his words on (#47). It is kept at once; the agent answers
   * in the DM when its turn comes (after a run going now). Throws, in plain words, when the agent cannot answer.
   */
  message(agentId: string, text: string, from: Exclude<AgentDmFrom, 'agent'>): AgentDmMessage {
    if (this.stopped) fail('unavailable', 'Ava Brain is stopping.');
    const dms = this.deps.dms;
    if (!dms) fail('unavailable', 'Agent messages are not set up in this Ava Brain.');
    const agent = this.deps.store.get(agentId);
    if (!agent) fail('not_found', 'Ava Brain does not have this agent yet. Open your browser once so it is sent over.');
    if (!agent.enabled) fail('invalid', `"${agent.name}" is paused. Turn it on in Agents first.`);
    if (!this.deps.assistant.ready()) fail('invalid', 'Set Ava’s model in the app’s Settings first.');
    const waiting = this.waiting.find(item => item.agentId === agentId);
    if (!waiting && this.waiting.length >= QUEUE_MAX) {
      fail('invalid', 'Too many agent runs are waiting. Try again soon.');
    }
    const message = dms.add(agentId, from, text, this.now());
    // A run already waiting reads the DM too; else one more is queued behind any run going now
    // A schedule's run waiting becomes his: it answers him whatever its runs a day say
    if (waiting) Object.assign(waiting, { dm: true, dueAt: null, occasion: 'The user wrote to you' });
    else
      this.enqueue({
        agentId,
        occasion: from === 'avi' ? 'The user wrote to you' : 'Ava passed on the user’s words',
        dueAt: null,
        dm: true,
      });
    return message;
  }

  /** Whether a message waits for this agent's answer. */
  isWaiting(agentId: string): boolean {
    return this.waiting.some(item => item.agentId === agentId);
  }

  /** Fires what is due. Public for tests; the timer calls it every 30 s. */
  tick(): void {
    if (this.stopped) return;
    const now = this.now();
    // No model: the extension runs these schedules (nothing is held), so their times pass here without a run
    if (!this.deps.assistant.ready()) {
      // A time the extension left to Ava Brain (before its hold ran out) waits for the model instead
      const heldUntil = this.deps.store.lastSyncAt() + BRAIN_AGENTS_HOLD_MS;
      for (const agent of this.deps.store.list()) {
        agent.schedules.forEach((schedule, idx) => {
          const kept = this.deps.store.next(agent.id, idx);
          const leftHere = kept && kept.nextAt !== null && kept.nextAt <= now && kept.nextAt < heldUntil;
          if (!kept || kept.cron !== schedule.cron || kept.nextAt === null || (kept.nextAt <= now && !leftHere)) {
            this.deps.store.setNext(agent.id, idx, schedule.cron, this.nextAfter(schedule, now));
          }
        });
      }
      return;
    }
    for (const agent of this.deps.store.list()) {
      agent.schedules.forEach((schedule, idx) => {
        const kept = this.deps.store.next(agent.id, idx);
        // New or changed: work out its next time from now, never fire for the past
        if (!kept || kept.cron !== schedule.cron) {
          this.deps.store.setNext(agent.id, idx, schedule.cron, this.nextAfter(schedule, now));
          return;
        }
        if (kept.nextAt === null || kept.nextAt > now) return;
        this.deps.store.setNext(agent.id, idx, schedule.cron, this.nextAfter(schedule, now));
        if (!agent.enabled) return;
        if (now - kept.nextAt > AGENT_CATCH_UP_MS) {
          this.deps.log.info('An agent’s scheduled time was missed (the Mac was asleep or off); skipped', {
            agent: agent.id,
          });
          return;
        }
        this.enqueue({ agentId: agent.id, occasion: `Its schedule (${this.when(kept.nextAt)})`, dueAt: kept.nextAt });
      });
    }
    this.drain();
  }

  private enqueue(item: Waiting): boolean {
    if (this.stopped || this.waiting.some(other => other.agentId === item.agentId)) return false;
    if (this.waiting.length >= QUEUE_MAX) {
      this.deps.log.warn('Too many agent runs waiting; one was dropped', { agent: item.agentId });
      return false;
    }
    this.waiting.push(item);
    this.drain();
    return true;
  }

  private drain(): void {
    while (!this.stopped && this.running.size < AGENT_CONCURRENCY) {
      const index = this.waiting.findIndex(item => !this.running.has(item.agentId));
      if (index < 0) return;
      const [item] = this.waiting.splice(index, 1);
      const agent = this.deps.store.get(item.agentId);
      if (!agent) continue;
      if (item.dueAt !== null && this.deps.store.runsSince(agent.id, this.startOfDay()) >= agent.runsPerDay) {
        this.deps.log.info('An agent reached its runs for today; its schedule waits for tomorrow', { agent: agent.id });
        continue;
      }
      const controller = new AbortController();
      this.running.set(agent.id, controller);
      const run = this.run(agent, item, controller.signal)
        .catch(error => this.deps.log.warn('An agent run could not be recorded', { error: (error as Error).message }))
        .finally(() => {
          this.running.delete(agent.id);
          this.inFlight.delete(run);
          this.drain();
        });
      this.inFlight.add(run);
    }
  }

  private async run(agent: BrainAgent, item: Waiting, signal: AbortSignal): Promise<void> {
    const { store } = this.deps;
    const { dms } = this.deps;
    const id = store.startRun(agent.id, item.occasion, item.dueAt, this.now());
    // A DM's words go after its own instructions, marked as the conversation they are
    const thread = item.dm && dms ? dmContext(dms.list(agent.id, 50), agent.name) : '';
    const instructions = thread
      ? `${agent.instructions}\n\nYour DM with the user (newest last). Answer the newest message there:\n${thread}`
      : agent.instructions;
    try {
      const answer = await this.deps.assistant.runAgent({
        conversation: `ag:${agent.id}`,
        name: agent.name,
        instructions,
        occasion: item.occasion,
        steps: agent.maxStepsPerRun,
        signal,
      });
      store.endRun(id, 'ok', answer, this.now());
      // Its answer is posted in its DM: the Inbox is where he reads the team
      dms?.add(agent.id, 'agent', answer, this.now(), Boolean(item.dm));
    } catch (error) {
      const plain = this.deps.plainError(error).slice(0, 300);
      store.endRun(id, 'error', plain, this.now());
      // A stop at shutdown is not news; a failed answer to his message is
      if (item.dm && !this.stopped) dms?.add(agent.id, 'agent', `I could not answer: ${plain}`, this.now(), true);
    }
  }

  /** Waits for the runs going now (tests). */
  async settled(): Promise<void> {
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight]);
  }

  private nextAfter(schedule: BrainAgent['schedules'][number], after: number): number | null {
    try {
      const next = new Cron(schedule.cron, { timezone: schedule.timezone ?? this.timeZone, paused: true }).nextRun(
        new Date(after),
      );
      return next ? next.getTime() : null;
    } catch {
      return null;
    }
  }

  private startOfDay(): number {
    const date = new Date(this.now());
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  private when(at: number): string {
    return new Date(at).toLocaleString('en-GB', {
      timeZone: this.timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}
