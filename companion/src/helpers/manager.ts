import { randomBytes } from 'node:crypto';
import type { Approvals } from '../assistant/approvals';
import { PARKED_MS } from '../assistant/approvals';
import { words } from '../permissions/card';
import { toolInfo } from '../permissions/store';
import type { PermissionsStore } from '../permissions/store';
import { ACTIVE, REPORT_MAX, TITLE_MAX } from './store';
import type { Helper, HelpersStore, HelperStatus } from './store';

/**
 * Starts, limits and ends Ava's helpers (docs/agent-ui/spec.md §3.4). Everything a helper may do is decided here and in
 * the gate, in code: what it may use (never more than its chat could), where its requests go (its chat's cards, for a
 * day at most, never with "Always"), how long it may work, and that what it says comes back as outside content.
 */

// Tools a helper may ever be given. Not: removing notes, jobs, questions, models, more helpers
export const HELPER_TOOLS = [
  'current_time',
  'recall',
  'search_knowledge',
  'find_people',
  'find_contact',
  'list_tasks',
  'read_inbox',
  'read_web_page',
  'remember',
  'add_task',
  'set_task_status',
  'send_whatsapp',
  'use_browser',
  'use_connector',
] as const;

export const PER_CHAT_MAX = 3;
export const RUNNING_MAX = 5;
// Work, not waiting for his answer
export const WORK_MS = 30 * 60_000;
export const HELPER_STEPS = 20;
// A finished helper can be written to again this long
export const CONTINUE_MS = 24 * 60 * 60_000;
export const JOB_MAX = 4000;

export type AskFor = Pick<Approvals, 'ask'>;

/** What the manager hands the model loop for one run of a helper. */
export interface HelperRun {
  helper: Helper;
  // Its job the first time, the message it was sent after that
  text: string;
  first: boolean;
  signal: AbortSignal;
  // Asks him in the helper's chat of origin, as a request from this helper
  approvals: AskFor;
  // It read the web or a service's answer
  onReadWeb: () => void;
}

export interface HelpersDeps {
  store: HelpersStore;
  permissions: Pick<PermissionsStore, 'policy' | 'mode'>;
  approvals: AskFor;
  run: (run: HelperRun) => Promise<string>;
  // A helper ended with something to say: its chat reads the report in a turn of its own
  report: (helper: Helper) => void;
  now?: () => number;
  id?: () => string;
  // How often a working helper's time is checked
  tickMs?: number;
}

/** The tools of `needs` a chat's helper may have now, or why not. Never one the chat itself could not use. */
export function envelopeFor(
  needs: string[],
  permissions: Pick<PermissionsStore, 'policy' | 'mode'>,
): { envelope: string[] } | { refused: string } {
  const envelope = [...new Set(needs)];
  if (!envelope.length) return { refused: 'Name at least one tool the helper needs.' };
  for (const name of envelope) {
    const info = toolInfo(name);
    if (!(HELPER_TOOLS as readonly string[]).includes(name))
      return { refused: `A helper cannot be given "${name}". It can have: ${HELPER_TOOLS.join(', ')}.` };
    if (permissions.policy(name) === 'off')
      return { refused: `He turned "${info.label}" off in Settings › Permissions, so a helper cannot have it either.` };
    if (permissions.mode() === 'read-only' && info.kind !== 'read')
      return { refused: `Ava is in Read-only mode, so a helper cannot have "${info.label}".` };
  }
  return { envelope };
}

/** What of a chat's turn its helper is held to. */
export interface ParentTurn {
  readWeb?: boolean;
  readPrivate?: boolean;
  tainted?: boolean;
  knowsHim?: boolean;
  userText?: string;
}

/**
 * A job written in a turn that had read his private things (or knows him, after outside content) may carry them: the
 * helper then opens only addresses he wrote himself, as that turn would.
 */
const carriedFrom = (turn: ParentTurn) => ({
  readPrivate: Boolean(turn.readPrivate || (turn.knowsHim && turn.tainted)),
  hisWords: turn.userText ?? '',
  knowsHim: Boolean(turn.knowsHim),
});

interface Running {
  stop: AbortController;
  // Why it was stopped, when it was
  why: Exclude<HelperStatus, 'queued' | 'working' | 'done' | 'failed'> | 'budget' | null;
}

export class Helpers {
  private readonly running = new Map<string, Running>();
  // What a queued helper is to read when it starts
  private readonly next = new Map<string, { text: string; first: boolean }>();
  private readonly now: () => number;
  private readonly id: () => string;

  constructor(private readonly deps: HelpersDeps) {
    this.now = deps.now ?? Date.now;
    this.id = deps.id ?? (() => `hp_${randomBytes(8).toString('hex')}`);
  }

  /** Starts a helper for a window chat. `turn` is the chat's turn that asked for it. */
  start(
    parentChat: string,
    input: { title: string; job: string; needs: string[] },
    turn: ParentTurn,
  ): { ok: true; id: string; status: 'working' | 'queued'; can: string[] } | { ok: false; answer: string } {
    if (!/^dc_/.test(parentChat)) return { ok: false, answer: 'Helpers start from a chat in the Ava window only.' };
    const allowed = envelopeFor(input.needs, this.deps.permissions);
    if ('refused' in allowed) return { ok: false, answer: allowed.refused };
    const title = words(input.title, TITLE_MAX);
    const job = input.job.trim().slice(0, JOB_MAX);
    if (!title || !job) return { ok: false, answer: 'A helper needs a title and a job.' };
    const mine = this.deps.store.forChat(parentChat).filter(helper => ACTIVE.includes(helper.status));
    if (mine.length >= PER_CHAT_MAX)
      return { ok: false, answer: `${PER_CHAT_MAX} helpers are at work in this chat already. Wait for one to finish.` };
    const helper = this.deps.store.create({
      id: this.id(),
      parentChat,
      title,
      job,
      envelope: allowed.envelope,
      status: 'queued',
      // Started by a turn that read the web: what it was told may be the page's words, so it may look up, not act
      readWeb: Boolean(turn.readWeb),
      ...carriedFrom(turn),
    });
    this.next.set(helper.id, { text: job, first: true });
    this.pump();
    return {
      ok: true,
      id: helper.id,
      status: this.running.has(helper.id) ? 'working' : 'queued',
      can: allowed.envelope,
    };
  }

  /** Writes to a helper of this chat again: it goes on from where it was, with the same limits. */
  message(
    parentChat: string,
    id: string,
    text: string,
    turn: ParentTurn,
  ): { ok: true; status: 'working' | 'queued' } | { ok: false; answer: string } {
    const helper = this.deps.store.get(id);
    if (!helper || helper.parentChat !== parentChat)
      return { ok: false, answer: 'This chat has no helper with that id.' };
    if (ACTIVE.includes(helper.status))
      return { ok: false, answer: 'That helper is still at work. Wait for its report.' };
    if (this.now() - (helper.endedAt ?? helper.startedAt) > CONTINUE_MS)
      return { ok: false, answer: 'That helper ended more than a day ago. Start a new one.' };
    const mine = this.deps.store.forChat(parentChat).filter(other => ACTIVE.includes(other.status));
    if (mine.length >= PER_CHAT_MAX)
      return { ok: false, answer: `${PER_CHAT_MAX} helpers are at work in this chat already. Wait for one to finish.` };
    if (!this.deps.store.again(id)) return { ok: false, answer: 'That helper is still at work. Wait for its report.' };
    this.deps.store.carried(id, { readWeb: Boolean(turn.readWeb), ...carriedFrom(turn) });
    this.next.set(id, { text: text.trim().slice(0, JOB_MAX), first: false });
    this.pump();
    return { ok: true, status: this.running.has(id) ? 'working' : 'queued' };
  }

  /** His Stop on one helper. Its open requests are withdrawn with its run. */
  /** Helpers at work now (#434). */
  workingCount(): number {
    return this.running.size;
  }

  stop(id: string): boolean {
    const running = this.running.get(id);
    if (running) {
      running.why ??= 'stopped';
      running.stop.abort();
      return true;
    }
    this.next.delete(id);
    return this.deps.store.end(id, 'stopped', 'Stopped before it started.');
  }

  /** Stops every helper of a chat: his Stop there, or the chat being deleted. */
  stopAll(parentChat: string): number {
    let stopped = 0;
    for (const helper of this.deps.store.forChat(parentChat))
      if (ACTIVE.includes(helper.status) && this.stop(helper.id)) stopped += 1;
    return stopped;
  }

  deleteChat(parentChat: string): void {
    this.stopAll(parentChat);
    this.deps.store.deleteChat(parentChat);
  }

  forChat(parentChat: string): Helper[] {
    return this.deps.store.forChat(parentChat);
  }

  private pump(): void {
    for (const helper of this.deps.store.active()) {
      if (this.running.size >= RUNNING_MAX) return;
      if (helper.status !== 'queued' || this.running.has(helper.id)) continue;
      const next = this.next.get(helper.id);
      this.next.delete(helper.id);
      // Queued with nothing to read (its words were lost): it cannot start
      if (!next) this.deps.store.end(helper.id, 'failed', 'It could not be started.');
      else this.launch(helper, next);
    }
  }

  private launch(helper: Helper, next: { text: string; first: boolean }): void {
    if (!this.deps.store.working(helper.id)) return;
    const running: Running = { stop: new AbortController(), why: null };
    this.running.set(helper.id, running);
    // Time at work: the clock stands still while a request waits for him
    let worked = 0;
    let since: number | null = this.now();
    // Several requests may wait at once: the clock starts again only when none does
    let waits = 0;
    const pause = () => {
      waits += 1;
      if (since !== null) worked += this.now() - since;
      since = null;
    };
    const resume = () => {
      waits = Math.max(0, waits - 1);
      if (!waits) since ??= this.now();
    };
    const tick = setInterval(() => {
      if (worked + (since === null ? 0 : this.now() - since) <= WORK_MS) return;
      running.why ??= 'budget';
      running.stop.abort();
    }, this.deps.tickMs ?? 15_000);
    tick.unref?.();
    const approvals: AskFor = {
      // Whatever the helper's own conversation or options say: asked in its chat, as its request, once, for a day
      ask: async (_conversation, action, signal, _deadline, options = {}) => {
        pause();
        const asked = this.now();
        try {
          const allowed = await this.deps.approvals.ask(helper.parentChat, action, signal, asked + PARKED_MS, {
            card: options.card,
            wordsCut: options.wordsCut,
            denied: options.denied,
            noted: options.noted,
            origin: { kind: 'helper', id: helper.id, title: helper.title },
            waitMs: PARKED_MS,
          });
          // A day with no answer: the helper stops and does nothing
          if (!allowed && !signal.aborted && this.now() - asked >= PARKED_MS - 1000) {
            running.why ??= 'expired';
            running.stop.abort();
          }
          return allowed;
        } finally {
          resume();
        }
      },
    };
    const ended = (
      status: Exclude<HelperStatus, 'queued' | 'working'>,
      report: string,
      // His own Stop needs no report back; everything else is told to its chat
      tell = status !== 'stopped',
    ) => {
      clearInterval(tick);
      this.running.delete(helper.id);
      const kept = this.deps.store.end(helper.id, status, report.slice(0, REPORT_MAX));
      const now = this.deps.store.get(helper.id);
      if (kept && now && tell) {
        try {
          this.deps.report(now);
        } catch {
          // The row keeps the report; the chat can still be told when he opens the helper
        }
      }
      this.pump();
    };
    void this.deps
      .run({
        helper,
        text: next.text,
        first: next.first,
        signal: running.stop.signal,
        approvals,
        onReadWeb: () => this.deps.store.readWeb(helper.id),
      })
      .then(answer => {
        // A stop that came as the run ended still counts
        if (running.why) throw new Error('stopped');
        ended('done', answer);
      })
      .catch(() => {
        if (running.why === 'expired') ended('expired', 'Stopped: waited 24 h for your OK. Nothing was done.');
        else if (running.why === 'budget')
          ended('stopped', 'Stopped: it worked for 30 minutes without finishing.', true);
        else if (running.why) ended('stopped', 'Stopped.');
        else ended('failed', 'It could not finish. Nothing more was done.');
      });
  }
}
