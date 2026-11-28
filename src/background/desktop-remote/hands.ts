import type { ThreadMessage, ThreadRecord } from '@extension/storage';
import type { BrowserTask } from '@src/shared/lib/protocol/companion';
import { answerOf } from '../whatsapp-remote/bridge';
import { plainOutside } from '../whatsapp-remote/format';

/**
 * The browser as Ava Brain's hands (docs/desktop-app.md §7.3, D7a): Ava's own loop runs in Ava Brain, and a task that
 * needs a page comes here. Each task runs as a chat of its own (origin 'desktop': every step that sends, posts or
 * deletes still asks in the panel through `reviewAction`) and its answer goes back. Pulling is what tells Ava Brain the
 * browser is connected. Everything it touches comes in as deps, so it is tested without Chrome or Ava Brain.
 */

export const ANSWER_MAX = 20_000;
// A task is forgotten here after Ava Brain has stopped waiting for it
const TASK_KEEP_MS = 10 * 60_000;

export interface HandsState {
  // The task's id → its chat and when it came
  tasks: Record<string, { threadId: string; at: number }>;
}

export const DEFAULT_HANDS_STATE: HandsState = { tasks: {} };

export interface BrowserHandsDeps {
  pull: () => Promise<BrowserTask[]>;
  done: (request: { id: string; ok: boolean; answer: string }) => Promise<unknown>;
  // Starts a new chat with the task; its id
  startTask: (text: string) => Promise<string>;
  messages: (threadId: string) => Promise<ThreadMessage[]>;
  getState: () => Promise<HandsState>;
  setState: (state: HandsState) => Promise<unknown>;
  now: () => number;
  warn: (message: string, error?: unknown) => void;
}

// What the task asks, framed so the chat knows it came from Ava Brain and its answer goes back as text
export function taskPrompt(task: string): string {
  return `${task}\n\n(This task came from Ava on the Mac. When you are done, answer with what you found, in plain words.)`;
}

export class BrowserHandsWorker {
  private pulling: Promise<void> | null = null;

  constructor(private readonly deps: BrowserHandsDeps) {}

  poll(): Promise<void> {
    this.pulling ??= this.pullOnce().finally(() => {
      this.pulling = null;
    });
    return this.pulling;
  }

  private async pullOnce(): Promise<void> {
    const tasks = await this.deps.pull();
    const state = await this.deps.getState();
    const kept: HandsState['tasks'] = {};
    for (const [id, item] of Object.entries(state.tasks)) {
      if (this.deps.now() - item.at < TASK_KEEP_MS) kept[id] = item;
    }
    for (const task of tasks) {
      if (kept[task.id]) continue;
      try {
        const threadId = await this.deps.startTask(taskPrompt(task.task));
        kept[task.id] = { threadId, at: this.deps.now() };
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
    await this.deps.setState({ tasks: kept });
  }

  /** A chat changed status: a task's answer or its error goes back to Ava Brain. A wait for a click stays here. */
  async onThreadUpdate(before: ThreadRecord, changes: Partial<ThreadRecord>): Promise<void> {
    if (!changes.status || changes.status === before.status) return;
    const thread = { ...before, ...changes };
    if (thread.status !== 'idle' && thread.status !== 'error') return;
    // Queued to try again by itself: Ava Brain hears when it is done
    if (thread.status === 'error' && thread.failure?.retryAt) return;
    const state = await this.deps.getState();
    const id = Object.entries(state.tasks).find(([, item]) => item.threadId === thread.id)?.[0];
    if (!id) return;
    const answer =
      thread.status === 'error'
        ? { ok: false, answer: plainOutside(thread.error?.message || 'The browser task stopped with an error.', 300) }
        : {
            ok: true,
            answer: (
              answerOf(await this.deps.messages(thread.id))?.content ?? 'The browser finished without an answer.'
            ).slice(0, ANSWER_MAX),
          };
    await this.deps.done({ id, ...answer });
    const latest = await this.deps.getState();
    const tasks = { ...latest.tasks };
    delete tasks[id];
    await this.deps.setState({ tasks });
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
