import { describe, expect, it, vi } from 'vitest';
import type { ThreadMessage, ThreadRecord } from '@extension/storage';
import { BrowserHandsWorker, DEFAULT_HANDS_STATE, taskPrompt } from '../hands';
import type { HandsState } from '../hands';

const TASK = { id: 'bt_abcdefghij', task: 'Read the weather page', conversation: 'dc_abcdefgh12', at: 1 };
const OTHER = { ...TASK, id: 'bt_klmnopqrst', task: 'Read the news' };

function setup(pulls: { tasks: (typeof TASK)[]; cancelled?: string[] }[] = [{ tasks: [TASK] }]) {
  let state: HandsState = DEFAULT_HANDS_STATE;
  let now = 1_000;
  let pull = 0;
  const threads = new Map<string, Partial<ThreadRecord>>();
  const done = vi.fn<(request: { id: string; ok: boolean; answer: string; waiting?: boolean }) => Promise<unknown>>(
    async () => ({ ok: true, kept: true }),
  );
  let started = 0;
  const startTask = vi.fn(async () => {
    started += 1;
    const id = `thread-${started}`;
    threads.set(id, { id, status: 'running' });
    return id;
  });
  const stopTask = vi.fn(async () => undefined);
  const messages: ThreadMessage[] = [];
  const worker = new BrowserHandsWorker({
    pull: async () => {
      const next = pulls[Math.min(pull++, pulls.length - 1)];
      return { tasks: next.tasks, cancelled: next.cancelled ?? [] };
    },
    done,
    startTask,
    stopTask,
    getThread: async id => threads.get(id) as ThreadRecord | undefined,
    messages: async () => messages,
    getState: async () => state,
    setState: async next => {
      state = next;
    },
    now: () => now,
    warn: () => undefined,
  });
  return {
    worker,
    done,
    startTask,
    stopTask,
    messages,
    threads,
    state: () => state,
    tick: (ms: number) => (now += ms),
  };
}

const thread = (over: Partial<ThreadRecord> = {}) =>
  ({ id: 'thread-1', status: 'running', origin: 'brain', ...over }) as ThreadRecord;

describe('BrowserHandsWorker', () => {
  it('runs each task once as a chat of its own and sends its answer back', async () => {
    const test = setup();
    await test.worker.poll();
    // Ava Brain hands it over again (a lost reply): it still runs once
    await test.worker.poll();
    expect(test.startTask).toHaveBeenCalledTimes(1);
    expect(test.startTask).toHaveBeenCalledWith(taskPrompt('Read the weather page'));

    test.messages.push(
      { seq: 1, actor: 'user', content: 'task' } as ThreadMessage,
      { seq: 2, actor: 'planner', content: 'Rain tomorrow' } as ThreadMessage,
    );
    await test.worker.onThreadUpdate(thread(), { status: 'idle' });
    expect(test.done).toHaveBeenCalledWith({ id: TASK.id, ok: true, answer: 'Rain tomorrow' });
    expect(test.state().tasks).toEqual({});
  });

  it('says when a task waits for his click, and that it is not the answer', async () => {
    const test = setup();
    await test.worker.poll();
    await test.worker.onThreadUpdate(thread(), { status: 'waiting_confirm' });
    expect(test.done).toHaveBeenCalledWith(expect.objectContaining({ id: TASK.id, waiting: true }));
    expect(Object.keys(test.state().tasks)).toEqual([TASK.id]);
  });

  it('keeps every task of one pull, even one that ends before the next starts', async () => {
    const test = setup([{ tasks: [TASK, OTHER] }]);
    test.startTask.mockImplementationOnce(async () => {
      test.threads.set('thread-x', { id: 'thread-x', status: 'idle' });
      return 'thread-x';
    });
    await test.worker.poll();
    // The first chat had ended by the time it was kept: its answer went anyway
    expect(test.done).toHaveBeenCalledWith(expect.objectContaining({ id: TASK.id, ok: true }));
    expect(Object.keys(test.state().tasks)).toEqual([OTHER.id]);
  });

  it('sends an answer again until Ava Brain takes it', async () => {
    const test = setup([{ tasks: [TASK] }, { tasks: [] }]);
    await test.worker.poll();
    test.done.mockRejectedValueOnce(new Error('offline'));
    await test.worker.onThreadUpdate(thread(), {
      status: 'error',
      error: { message: 'Page did not load' } as ThreadRecord['error'],
    });
    expect(test.state().tasks[TASK.id]?.answer).toEqual({ ok: false, answer: 'Page did not load' });
    await test.worker.poll();
    expect(test.done).toHaveBeenLastCalledWith({ id: TASK.id, ok: false, answer: 'Page did not load' });
    expect(test.state().tasks).toEqual({});
  });

  it('does not answer while a chat retries by itself', async () => {
    const test = setup();
    await test.worker.poll();
    await test.worker.onThreadUpdate(thread(), { status: 'error', failure: { retryAt: 5 } as ThreadRecord['failure'] });
    expect(test.done).not.toHaveBeenCalled();
  });

  it('stops the chat of a task Ava Brain gave up on', async () => {
    const test = setup([{ tasks: [TASK] }, { tasks: [], cancelled: [TASK.id] }]);
    await test.worker.poll();
    await test.worker.poll();
    expect(test.stopTask).toHaveBeenCalledWith('thread-1');
    expect(test.state().tasks).toEqual({});
  });

  it('answers at once when the chat cannot start, and ignores chats that are not tasks', async () => {
    const test = setup();
    test.startTask.mockRejectedValueOnce(new Error('No model set'));
    await test.worker.poll();
    expect(test.done).toHaveBeenCalledWith(expect.objectContaining({ id: TASK.id, ok: false }));
    test.done.mockClear();
    await test.worker.onThreadUpdate(thread({ id: 'other' }), { status: 'idle' });
    expect(test.done).not.toHaveBeenCalled();
  });

  it('forgets tasks Ava Brain stopped waiting for', async () => {
    const test = setup();
    await test.worker.poll();
    test.tick(11 * 60_000);
    await test.worker.poll();
    expect(test.startTask).toHaveBeenCalledTimes(2);
  });
});
