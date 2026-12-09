import type { ThreadMessage, ThreadRecord } from '@extension/storage';
import { BROWSER_ANSWER_MAX, BROWSER_WATCH_MS } from '@src/shared/lib/protocol/companion';
import type {
  BrowserProgress,
  BrowserRequest,
  BrowserRequestSettled,
  BrowserTask,
} from '@src/shared/lib/protocol/companion';
import { answerOf } from '../whatsapp-remote/bridge';
import { describeRequest, plainOutside } from '../whatsapp-remote/format';

/**
 * The browser as Ava Brain's hands (docs/desktop-app.md §7.3, D7a): Ava's own loop runs in Ava Brain, and a task that
 * needs a page comes here. Each task runs as a chat of its own with origin 'brain' (the model's words, not his: it
 * runs like an agent's, and every step that sends, posts or deletes asks in the panel through `reviewAction`). Its
 * answer goes back, and is sent again at each pull until Ava Brain has it. Pulling is what tells Ava Brain the browser
 * is connected. Everything it touches comes in as deps, so it is tested without Chrome or Ava Brain.
 */

// A task is forgotten here after Ava Brain has stopped waiting for it
const TASK_KEEP_MS = 10 * 60_000;

export interface HandsTask {
  threadId: string;
  at: number;
  // The answer, kept until Ava Brain took it
  answer?: { ok: boolean; answer: string };
}

export interface HandsState {
  tasks: Record<string, HandsTask>;
}

export const DEFAULT_HANDS_STATE: HandsState = { tasks: {} };

export type BrowserTaskCommand = 'pause' | 'resume' | 'show';

export interface BrowserHandsDeps {
  pull: () => Promise<{
    tasks: BrowserTask[];
    cancelled: string[];
    commands?: { id: string; command: BrowserTaskCommand }[];
    watched?: string[];
    answers?: { id: string; requestId: string; approved: boolean }[];
  }>;
  // Throws when Ava Brain did not take it
  done: (request: {
    id: string;
    ok: boolean;
    answer: string;
    waiting?: boolean;
    request?: BrowserRequest;
  }) => Promise<unknown>;
  // His click in the Ava app on a request a task waits on (docs/agent-ui/spec.md §3.5). The gate here owns the
  // request: false when the chat no longer waits on it (answered in the panel first, or changed)
  answer?: (threadId: string, requestId: string, approved: boolean) => Promise<boolean>;
  settled?: (result: BrowserRequestSettled) => Promise<unknown>;
  // The note a chat gets when he says no to a step, for its subject: how a task that ended on his "no" is told apart
  declinedNote?: (subject: string) => string;
  // Starts a new chat with the task; its id
  startTask: (text: string) => Promise<string>;
  stopTask: (threadId: string) => Promise<unknown>;
  getThread: (threadId: string) => Promise<ThreadRecord | undefined>;
  messages: (threadId: string) => Promise<ThreadMessage[]>;
  getState: () => Promise<HandsState>;
  setState: (state: HandsState) => Promise<unknown>;
  now: () => number;
  warn: (message: string, error?: unknown) => void;
  // The app's live card (docs/desktop-tasks-browser.md, part 1): his clicks on a running task, and how it goes
  command?: (threadId: string, command: BrowserTaskCommand) => Promise<unknown>;
  describe?: (threadId: string) => Promise<BrowserProgress | null>;
  progress?: (items: { id: string; progress: BrowserProgress }[]) => Promise<unknown>;
  // A watched card (docs/agent-ui/spec.md §3.5): a larger picture of the task's page, and where it goes
  frame?: (threadId: string) => Promise<string | null>;
  sendFrame?: (id: string, frame: string) => Promise<{ watched: boolean }>;
}

/** A waiting request as Ava Brain's card needs it: what the page and the agent said, cut to size, as plain text. */
export function requestFor(request: ThreadRecord['pendingRequest']): BrowserRequest | null {
  if (!request) return null;
  let site: string | null = null;
  try {
    const url = new URL(request.pageUrl);
    site = url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname.slice(0, 200) : null;
  } catch {
    site = null;
  }
  return {
    id: request.id.slice(0, 100),
    mode: request.mode,
    kind: String(request.kind).slice(0, 40),
    intent: plainOutside(request.intent || '', 300),
    target: plainOutside(request.target || '', 200),
    site,
    fields: (request.fields ?? [])
      .slice(0, 12)
      .map(field => ({ label: plainOutside(field.label || '', 100), value: plainOutside(field.value || '', 300) })),
    context: plainOutside(request.context || '', 600),
    repeat: Boolean(request.repeat),
    // Questions and a higher cost cap are answered in the panel, where their own controls are
    answerable: request.kind !== 'questions' && request.kind !== 'cap',
  };
}

// What the task asks, framed so the chat knows it came from Ava Brain and its answer goes back as text
export function taskPrompt(task: string): string {
  return `${task}\n\n(This task came from Ava on the Mac. When you are done, answer with what you found, in plain words.)`;
}

export class BrowserHandsWorker {
  private pulling: Promise<void> | null = null;
  // An older Ava Brain has no progress route: asked once, then left alone until the worker restarts
  private progressUnknown = false;
  // Tasks whose card he is looking at, and until when (from the last pull); frames go only for these
  private readonly watchedUntil = new Map<string, number>();
  private framing = false;
  private frameTurn = 0;
  // Requests answered from the Ava app, so their leaving "waiting" is not also reported as answered in the panel
  private readonly answeredHere = new Map<string, BrowserRequestSettled['outcome']>();
  // Every change to the state goes through here, one at a time, so none is lost to another
  private queue: Promise<unknown> = Promise.resolve();

  // What each chat last asked him for, to tell Ava Brain when a task ended because he said no
  private readonly asked = new Map<string, string>();

  constructor(private readonly deps: BrowserHandsDeps) {}

  private update<T>(change: (state: HandsState) => { state: HandsState; result: T }): Promise<T> {
    const next = this.queue.then(async () => {
      const { state, result } = change(await this.deps.getState());
      await this.deps.setState(state);
      return result;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  poll(): Promise<void> {
    this.pulling ??= this.pullOnce()
      .then(() => this.sendProgress())
      .finally(() => {
        this.pulling = null;
      });
    return this.pulling;
  }

  private async pullOnce(): Promise<void> {
    const { tasks, cancelled, commands = [], watched = [], answers = [] } = await this.deps.pull();
    const now = this.deps.now();
    for (const id of watched) this.watchedUntil.set(id, now + BROWSER_WATCH_MS);
    const known = await this.update(state => {
      const kept: HandsState['tasks'] = {};
      for (const [id, item] of Object.entries(state.tasks)) if (now - item.at < TASK_KEEP_MS) kept[id] = item;
      return { state: { tasks: kept }, result: kept };
    });
    for (const id of cancelled) {
      const item = known[id];
      if (item && !item.answer) await this.deps.stopTask(item.threadId).catch(() => undefined);
      await this.update(state => {
        const next = { ...state.tasks };
        delete next[id];
        return { state: { tasks: next }, result: null };
      });
    }
    // His clicks in the app, on a task still running here (only a task Ava Brain gave: its chat is origin 'brain')
    for (const { id, command } of commands) {
      const item = known[id];
      if (!item || item.answer || cancelled.includes(id) || !this.deps.command) continue;
      await this.deps
        .command(item.threadId, command)
        .catch(error => this.deps.warn('A click on a browser task failed', error));
    }
    // His clicks in the app on a waiting request. The chat's own gate decides: the first answer wins there
    for (const { id, requestId, approved } of answers) {
      const item = known[id];
      if (!item || item.answer || cancelled.includes(id) || !this.deps.answer) continue;
      // Ava Brain sends a click until it hears the outcome: applied once, the outcome said again
      let outcome = this.answeredHere.get(requestId);
      if (!outcome) {
        // Marked before it is applied, so the chat going on is not also reported as answered in the panel
        this.answeredHere.set(requestId, 'gone');
        let taken: boolean;
        try {
          taken = await this.deps.answer(item.threadId, requestId, approved);
        } catch (error) {
          // Not applied and not refused: the click comes again with the next pull
          this.answeredHere.delete(requestId);
          this.deps.warn('A click on a browser request was not applied', error);
          continue;
        }
        if (!taken) {
          // The chat may not have written its request down yet: still waiting on it means "try again", not "gone"
          const thread = await this.deps.getThread(item.threadId).catch(() => null);
          if (thread?.status === 'waiting_confirm' && thread.pendingRequest?.id === requestId) {
            this.answeredHere.delete(requestId);
            continue;
          }
        }
        outcome = taken ? (approved ? 'approved' : 'declined') : 'gone';
        this.answeredHere.set(requestId, outcome);
        if (this.answeredHere.size > 50) this.answeredHere.delete(this.answeredHere.keys().next().value as string);
      }
      await this.deps
        .settled?.({ id, requestId, outcome })
        .catch(error => this.deps.warn('A browser request’s outcome was not sent', error));
    }
    // Answers Ava Brain has not taken yet go again
    for (const [id, item] of Object.entries(known)) if (item.answer && !cancelled.includes(id)) await this.send(id);
    for (const task of tasks) {
      if (known[task.id]) continue;
      try {
        const threadId = await this.deps.startTask(taskPrompt(task.task));
        // Kept at once, so a chat that ends before the rest start still finds its task
        await this.update(state => ({
          state: { tasks: { ...state.tasks, [task.id]: { threadId, at: this.deps.now() } } },
          result: null,
        }));
        // It may have ended already, before it was kept
        const thread = await this.deps.getThread(threadId).catch(() => undefined);
        if (thread && (thread.status === 'idle' || thread.status === 'error')) await this.finish(thread);
      } catch (error) {
        this.deps.warn('A browser task did not start', error);
        await this.deps
          .done({
            id: task.id,
            ok: false,
            answer: plainOutside(`The browser could not start it: ${messageOf(error)}`, 300),
          })
          .catch(() => undefined);
      }
    }
  }

  /**
   * One frame for one watched task, called about once a second. One per call, in turn: Chrome allows two captures a
   * second for the whole browser. Nothing is sent for a task nobody watches, one that ended, or one he paused.
   */
  async frames(): Promise<void> {
    const { frame, sendFrame } = this.deps;
    if (!frame || !sendFrame || this.framing) return;
    const now = this.deps.now();
    for (const [id, until] of this.watchedUntil) if (until <= now) this.watchedUntil.delete(id);
    const fresh = [...this.watchedUntil.keys()];
    if (!fresh.length) return;
    this.framing = true;
    try {
      const id = fresh[this.frameTurn++ % fresh.length];
      const item = (await this.deps.getState()).tasks[id];
      if (!item || item.answer) {
        this.watchedUntil.delete(id);
        return;
      }
      const taken = await frame(item.threadId).catch(() => null);
      if (!taken) return;
      const reply = await sendFrame(id, taken).catch(() => null);
      // Ava Brain says nobody watches any more (or it is older and has no such route): stop until the next pull
      if (!reply?.watched) this.watchedUntil.delete(id);
    } finally {
      this.framing = false;
    }
  }

  /** How the tasks still running here go, for the app's live card. Best effort: a miss is sent at the next pull. */
  private async sendProgress(): Promise<void> {
    const { describe, progress } = this.deps;
    if (!describe || !progress || this.progressUnknown) return;
    const running = Object.entries((await this.deps.getState()).tasks).filter(([, item]) => !item.answer);
    if (!running.length) return;
    const items: { id: string; progress: BrowserProgress }[] = [];
    for (const [id, item] of running.slice(0, 10)) {
      const said = await describe(item.threadId).catch(() => null);
      if (said) items.push({ id, progress: said });
    }
    if (!items.length) return;
    await progress(items).catch(error => {
      if ((error as { kind?: string } | null)?.kind === 'not_found') this.progressUnknown = true;
      else this.deps.warn('Browser progress not sent', error);
    });
  }

  /** A chat changed status: a task's answer or error goes back to Ava Brain, and a wait for his click is said. */
  async onThreadUpdate(before: ThreadRecord, changes: Partial<ThreadRecord>): Promise<void> {
    if (!changes.status || changes.status === before.status) return;
    const thread = { ...before, ...changes };
    // It waited on a request and goes on: answered in the panel here, unless the app's click did it
    const was = before.status === 'waiting_confirm' ? before.pendingRequest : null;
    if (was && thread.status === 'running' && !this.answeredHere.has(was.id) && this.deps.settled) {
      const id = this.idOf(await this.deps.getState(), thread.id);
      // A fresh run of the chat (a retry) also leaves "waiting", and then nothing was answered
      const outcome = 'runStartedAt' in changes ? 'gone' : 'elsewhere';
      if (id) await this.deps.settled({ id, requestId: was.id, outcome }).catch(() => undefined);
    }
    if (thread.status === 'waiting_confirm') {
      const id = this.idOf(await this.deps.getState(), thread.id);
      if (id) {
        const subject = thread.pendingRequest?.target || thread.pendingRequest?.intent;
        if (subject) this.asked.set(thread.id, subject);
        // Ava Brain frames it for where he is (the window, or WhatsApp)
        const what = describeRequest(thread.pendingRequest);
        const request = requestFor(thread.pendingRequest);
        await this.deps
          .done({ id, ok: true, answer: plainOutside(what, 500), waiting: true, ...(request ? { request } : {}) })
          .catch(() => undefined);
      }
      return;
    }
    if (thread.status === 'idle' || thread.status === 'error') await this.finish(thread);
  }

  private idOf(state: HandsState, threadId: string): string | undefined {
    return Object.entries(state.tasks).find(([, item]) => item.threadId === threadId)?.[0];
  }

  private async finish(thread: ThreadRecord): Promise<void> {
    // Queued to try again by itself: Ava Brain hears when it is done
    if (thread.status === 'error' && thread.failure?.retryAt) return;
    const id = this.idOf(await this.deps.getState(), thread.id);
    if (!id) return;
    const messages = thread.status === 'error' ? [] : await this.deps.messages(thread.id);
    const refused = thread.status === 'error' ? null : this.refusedIn(thread.id, messages);
    this.asked.delete(thread.id);
    const answer =
      thread.status === 'error'
        ? { ok: false, answer: plainOutside(thread.error?.message || 'The browser task stopped with an error.', 300) }
        : refused
          ? // His "no" is the result: the planner's earlier words would read as if the step was done
            { ok: false, answer: plainOutside(`The user said no to this step, so it was not done: ${refused}`, 300) }
          : {
              ok: true,
              answer: (answerOf(messages)?.content ?? 'The browser finished without an answer.').slice(
                0,
                BROWSER_ANSWER_MAX,
              ),
            };
    await this.update(state => {
      const item = state.tasks[id];
      if (!item) return { state, result: null };
      return { state: { tasks: { ...state.tasks, [id]: { ...item, answer } } }, result: null };
    });
    await this.send(id);
  }

  /** The step he said no to in this turn, if the chat's last request ended that way. */
  private refusedIn(threadId: string, messages: ThreadMessage[]): string | null {
    const subject = this.asked.get(threadId);
    if (!subject || !this.deps.declinedNote) return null;
    const note = this.deps.declinedNote(subject);
    let lastUser = -1;
    messages.forEach((message, index) => {
      if (message.actor === 'user') lastUser = index;
    });
    return messages.slice(lastUser + 1).some(message => message.actor === 'system' && message.content === note)
      ? subject
      : null;
  }

  /** Sends a kept answer; forgets the task only once Ava Brain took it. */
  private async send(id: string): Promise<void> {
    const item = (await this.deps.getState()).tasks[id];
    if (!item?.answer) return;
    try {
      await this.deps.done({ id, ...item.answer });
    } catch (error) {
      this.deps.warn('A browser answer did not reach Ava Brain; it goes again at the next pull', error);
      return;
    }
    await this.update(state => {
      const next = { ...state.tasks };
      delete next[id];
      return { state: { tasks: next }, result: null };
    });
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
